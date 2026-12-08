// The per-workspace "Policy review" setting, with an admin and a member who joined by code:
// off by default (publish directly) → on (submit/approve/reject) → off with work waiting
// (back to draft). Also checks the API and the database refuse what the UI hides.
import { readFileSync } from 'node:fs'
import { assert, createWorkspace, openReviewSettings, runJourney, signUp, sql, uniqueUser } from '../lib.mjs'

const anonKey = readFileSync(new URL('../../../../../.verify/run/api.env', import.meta.url), 'utf8').match(/POLICYDESK_SUPABASE_ANON_KEY=(\S+)/)[1]

await runJourney('policy-review-setting', async ({ page: admin, env, shot, record, evidenceDir }) => {
  const evidence = []
  const note = (line) => evidence.push(line)
  const adminUser = uniqueUser('review-admin')
  await signUp(admin, adminUser)
  const ws = await createWorkspace(admin, `Review setting ${adminUser.name}`)

  await admin.goto(`/${ws}/team`)
  await admin.getByRole('button', { name: 'Create join code' }).click()
  await admin.getByRole('button', { name: 'Create code' }).click()
  const code = await admin.locator('.team-created-code code').innerText()
  await admin.keyboard.press('Escape')

  const memberContext = await admin.context().browser().newContext({ baseURL: env.VERIFY_WEB_URL, viewport: { width: 1440, height: 900 } })
  const member = await memberContext.newPage()
  const memberUser = uniqueUser('review-member')
  await signUp(member, memberUser)
  await member.getByRole('button', { name: /Join with a code/ }).click()
  await member.getByLabel('Join code').fill(code)
  await member.getByRole('button', { name: 'Join workspace' }).click()
  await member.getByRole('button').filter({ hasText: `Review setting ${adminUser.name}` }).click()
  await member.waitForURL(new RegExp(ws))
  const memberShot = (name) => member.screenshot({ path: `${evidenceDir}/member-${name}.png`, fullPage: true })

  const reviewSwitch = (page) => page.getByRole('switch', { name: 'Policy review' })
  const heading = (page, name) => page.getByRole('heading', { name, exact: true })
  const row = (id) => sql(`select status, version from public.policies where id = '${id}'`)
  const actions = (id) => sql(`select action from public.policy_approval_events where policy_id = '${id}' order by occurred_at`).split('\n')

  async function createPolicy(page, name, button) {
    await page.goto(`/${ws}/policies`)
    await page.getByRole('button', { name: 'New policy' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await dialog.getByLabel('Policy name').fill(name)
    await dialog.getByRole('button', { name: button }).click()
    await page.waitForURL(/\/policies\/[0-9a-f-]{36}$/)
    return page.url().split('/').pop()
  }
  const open = (page, id) => page.goto(`/${ws}/policies/${id}`)
  async function editSummary(page, text) {
    await page.getByRole('button', { name: 'Edit' }).click()
    const dialog = page.getByRole('dialog', { name: 'Update policy' })
    await dialog.getByLabel(/Summary/).fill(text)
    return dialog
  }

  // ---------- Default: off ----------
  assert(sql(`select policy_review_enabled from public.workspaces where id = '${ws}'`) === 'f', 'a new workspace has review off')
  await openReviewSettings(admin, ws)
  await reviewSwitch(admin).waitFor()
  assert(await reviewSwitch(admin).getAttribute('aria-checked') === 'false', 'admin sees the switch off')
  await shot('admin-settings-default-off')

  await openReviewSettings(member, ws)
  await member.getByText('Only workspace admins can change this.').waitFor()
  assert(await reviewSwitch(member).getAttribute('aria-readonly') === 'true', 'member switch is read-only')
  await reviewSwitch(member).focus()
  await member.keyboard.press('Space')
  await reviewSwitch(member).click({ force: true })
  await member.waitForTimeout(500)
  assert(await reviewSwitch(member).getAttribute('aria-checked') === 'false', 'member cannot flip the switch')
  await memberShot('settings-read-only')

  const adminLive = await createPolicy(admin, 'Admin direct publish', 'Publish policy')
  await heading(admin, 'Published').waitFor()
  assert(row(adminLive) === 'active\t1', `admin publish: ${row(adminLive)}`)
  assert(await admin.getByRole('button', { name: /Submit for approval|Approve|Reject/ }).count() === 0, 'no approval actions when off')
  await shot('off-admin-published')

  const memberLive = await createPolicy(member, 'Member direct publish', 'Publish policy')
  await heading(member, 'Published').waitFor()
  assert(row(memberLive) === 'active\t1', `member publish: ${row(memberLive)}`)
  assert(await member.getByRole('switch', { name: /Turn policy/ }).count() === 0, 'member has no on/off switch')

  const draft = await createPolicy(member, 'Member draft', 'Save as draft')
  await heading(member, 'Not published').waitFor()
  assert(row(draft) === 'draft\t1', `draft: ${row(draft)}`)
  await memberShot('off-draft')
  await member.getByRole('button', { name: 'Publish', exact: true }).click()
  await heading(member, 'Published').waitFor()
  assert(row(draft) === 'active\t1', `published draft: ${row(draft)}`)
  assert(await member.evaluate(() => document.activeElement?.id) === 'approval-summary', 'focus stays on the card after publishing')

  await open(member, memberLive)
  let dialog = await editSummary(member, 'Edited while review is off.')
  assert(await dialog.getByRole('button', { name: 'Save as draft' }).count() === 0, 'a published policy has no draft button')
  await memberShot('off-edit-published')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert(row(memberLive) === 'active\t2', `edit keeps it active: ${row(memberLive)}`)

  await open(admin, memberLive)
  await admin.getByRole('switch', { name: 'Turn policy off' }).click()
  await admin.getByRole('switch', { name: 'Turn policy on' }).waitFor()
  await open(member, memberLive)
  await member.getByText('This policy is switched off.').waitFor()
  dialog = await editSummary(member, 'Edited while turned off.')
  await dialog.getByText('Saving keeps it off until an admin turns it on.').waitFor()
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert(row(memberLive) === 'inactive\t3', `editing never turns a policy on: ${row(memberLive)}`)

  await admin.goto(`/${ws}`)
  await admin.getByText('Current status').waitFor()
  await admin.locator('.status-legend').getByText('Draft').waitFor()
  assert(await admin.locator('.status-legend').getByText(/Pending|Rejected/).count() === 0, 'no pending/rejected legend when off')
  assert(await admin.locator('.approval-banner').count() === 0, 'no banner when off')
  await shot('off-overview')
  await admin.goto(`/${ws}/policies?status=pending`)
  await admin.getByRole('button', { name: 'Filter by status: All statuses' }).click()
  assert(await admin.getByRole('option', { name: /Pending|Rejected/ }).count() === 0, 'no pending/rejected filter when off')
  await admin.getByRole('option', { name: 'Draft' }).waitFor()
  await shot('off-status-filter')
  await admin.keyboard.press('Escape')

  // ---------- Direct calls while off ----------
  const token = async (user) => (await (await fetch(`${env.VERIFY_API_URL}/auth/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: user.email, password: user.password }) })).json()).session.accessToken
  const adminToken = await token(adminUser)
  const memberToken = await token(memberUser)
  const api = async (who, method, path, body) => {
    const response = await fetch(`${env.VERIFY_API_URL}${path}${path.includes('?') ? '&' : '?'}workspace_id=${ws}`, { method, headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  async function expectStatus(label, call, status) {
    const result = await call
    note(`${label}: ${result.status} ${result.body?.detail ?? result.body?.message ?? ''}`)
    assert(result.status === status, `${label} expected ${status}, got ${result.status} ${JSON.stringify(result.body)}`)
    return result.body
  }
  const spare = await expectStatus('off: create asking for pending', api(memberToken, 'POST', '/policies', { name: 'Asked for pending', status: 'pending' }), 201)
  assert(spare.status === 'active', 'the API, not the client, decides the status')
  const apiDraft = await expectStatus('off: create draft', api(memberToken, 'POST', '/policies', { name: 'API draft', status: 'draft' }), 201)
  await expectStatus('off: member submit', api(memberToken, 'POST', `/policies/${apiDraft.id}/submit`, {}), 409)
  await expectStatus('off: admin approve', api(adminToken, 'POST', `/policies/${apiDraft.id}/approve`, {}), 409)
  await expectStatus('off: admin reject', api(adminToken, 'POST', `/policies/${apiDraft.id}/reject`, { note: 'no' }), 409)
  await expectStatus('off: member approve', api(memberToken, 'POST', `/policies/${apiDraft.id}/approve`, {}), 403)
  await expectStatus('off: member turns policy off', api(memberToken, 'PATCH', `/policies/${spare.id}/status`, { status: 'inactive' }), 403)
  await expectStatus('off: published back to draft', api(memberToken, 'PUT', `/policies/${spare.id}`, { name: 'Changed', status: 'draft' }), 409)
  await expectStatus('off: member changes setting', api(memberToken, 'PUT', '/workspace-settings', { policyReviewEnabled: true }), 403)

  const rest = async (who, method, path, body) => {
    const response = await fetch(`${env.VERIFY_SUPABASE_URL}/rest/v1/${path}`, { method, headers: { apikey: anonKey, authorization: `Bearer ${who}`, 'content-type': 'application/json', prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  const userId = sql(`select id from auth.users where email = '${memberUser.email}'`)
  for (const [who, name] of [[memberToken, 'member'], [adminToken, 'admin']]) {
    await expectStatus(`PostgREST ${name} insert active policy`, rest(who, 'POST', 'policies', { workspace_id: ws, owner_id: userId, name: 'bypass', status: 'active' }), 403)
    await expectStatus(`PostgREST ${name} update policy status`, rest(who, 'PATCH', `policies?id=eq.${apiDraft.id}`, { status: 'active' }), 403)
    await expectStatus(`PostgREST ${name} update workspace setting`, rest(who, 'PATCH', `workspaces?id=eq.${ws}`, { policy_review_enabled: true }), 403)
    await expectStatus(`PostgREST ${name} call setting function`, rest(who, 'POST', 'rpc/set_workspace_policy_review', { p_workspace_id: ws, p_enabled: true, p_actor_id: userId, p_actor_name: 'x' }), 403)
  }
  assert(row(apiDraft.id) === 'draft\t1', 'direct calls changed nothing')

  // Label renames also write policies, now through the service role.
  const label = await expectStatus('member creates label', api(memberToken, 'POST', '/labels', { name: 'Before' }), 201)
  const labelled = await expectStatus('member creates labelled policy', api(memberToken, 'POST', '/policies', { name: 'Labelled', labels: ['Before'], status: 'draft' }), 201)
  await expectStatus('member renames label', api(memberToken, 'PATCH', `/labels/${label.id}`, { name: 'After' }), 200)
  assert(sql(`select labels from public.policies where id = '${labelled.id}'`) === '{After}', 'label rename reaches policies')

  // ---------- Turn on, by keyboard ----------
  await openReviewSettings(admin, ws)
  await reviewSwitch(admin).focus()
  await admin.keyboard.press('Space')
  await admin.getByText('Policy review turned on').waitFor()
  assert(await reviewSwitch(admin).getAttribute('aria-checked') === 'true', 'switch is on')
  await shot('admin-settings-on')
  await openReviewSettings(member, ws)
  await member.getByText('New and edited policies wait until a workspace admin approves them.').waitFor()
  await memberShot('settings-on-read-only')
  assert(row(adminLive) === 'active\t1' && row(memberLive) === 'inactive\t3', 'turning on leaves published policies alone')

  const approved = await createPolicy(member, 'Reviewed and approved', 'Submit for approval')
  await heading(member, 'Waiting for approval').waitFor()
  const rejected = await createPolicy(member, 'Reviewed and rejected', 'Submit for approval')
  const waiting = await createPolicy(member, 'Still waiting', 'Submit for approval')
  assert(row(approved) === 'pending\t1', `submit: ${row(approved)}`)
  assert(await member.getByRole('button', { name: 'Approve' }).count() === 0, 'member cannot approve')

  await open(admin, approved)
  await admin.getByRole('button', { name: 'Approve' }).click()
  await admin.getByRole('dialog', { name: 'Approve this policy' }).getByRole('button', { name: 'Approve', exact: true }).click()
  await heading(admin, 'Approved').waitFor()
  await open(admin, rejected)
  await admin.getByRole('button', { name: 'Reject' }).click()
  const rejectDialog = admin.getByRole('dialog', { name: 'Reject this policy' })
  await rejectDialog.getByLabel(/Reason/).fill('Needs an owner.')
  await rejectDialog.getByRole('button', { name: 'Reject', exact: true }).click()
  await heading(admin, 'Changes requested').waitFor()
  await open(admin, adminLive)
  await heading(admin, 'Saved without review').waitFor()
  await shot('on-published-earlier')
  await admin.goto(`/${ws}`)
  await admin.locator('.approval-banner').getByText('1 policy is waiting for approval.').waitFor()
  await admin.locator('.status-legend').getByText('Rejected').waitFor()
  await shot('on-overview')

  // ---------- ON → OFF with work waiting ----------
  await openReviewSettings(admin, ws)
  await reviewSwitch(admin).focus()
  await admin.keyboard.press('Space')
  const confirm = admin.getByRole('alertdialog', { name: 'Turn off policy review?' })
  await confirm.getByText('2 policies (1 waiting for approval and 1 rejected) will return to draft. Nothing is published automatically.').waitFor()
  await shot('confirm-turn-off')
  await admin.keyboard.press('Escape')
  await confirm.waitFor({ state: 'hidden' })
  assert(await reviewSwitch(admin).getAttribute('aria-checked') === 'true' && row(waiting) === 'pending\t1', 'Escape cancels')
  await admin.keyboard.press('Space') // focus came back to the switch
  await confirm.getByText('will return to draft').waitFor()
  await confirm.getByRole('button', { name: 'Turn off review' }).focus()
  await admin.keyboard.press('Enter')
  await admin.getByText('2 policies returned to draft.').waitFor()
  await shot('turned-off')
  assert(row(waiting) === 'draft\t1' && row(rejected) === 'draft\t1', 'unapproved policies are drafts')
  assert(row(approved) === 'active\t1' && row(memberLive) === 'inactive\t3', 'approved policies are untouched')
  assert(actions(waiting).join() === 'submitted,returned_to_draft', `history: ${actions(waiting)}`)
  assert(actions(rejected).join() === 'submitted,rejected,returned_to_draft', `history: ${actions(rejected)}`)

  // The author sees the draft, with the rejection still in its history.
  await open(member, rejected)
  await heading(member, 'Not published').waitFor()
  await member.getByText('returned the policy to draft').waitFor()
  await member.getByText('Needs an owner.').waitFor()
  await memberShot('returned-to-draft-history')
  await open(admin, waiting)
  await heading(admin, 'Not published').waitFor()
  assert(await admin.getByRole('button', { name: /Approve|Reject/ }).count() === 0, 'approval actions are gone')

  record('db.txt', `${evidence.join('\n')}\n\npolicies:\n${sql(`select name, status, version from public.policies where workspace_id = '${ws}' order by created_at`)}\n\nevents:\n${sql(`select policy_name, action, actor_name, note from public.policy_approval_events where workspace_id = '${ws}' order by occurred_at`)}\n`)

  // ---------- Dark theme and 360px ----------
  for (const theme of ['light', 'dark']) {
    for (const [name, page] of [['admin', admin], ['member', member]]) {
      await page.setViewportSize({ width: 360, height: 780 })
      await page.evaluate((value) => localStorage.setItem('zentra-theme', value), theme)
      await openReviewSettings(page, ws)
      await reviewSwitch(page).waitFor()
      await page.waitForTimeout(600)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      assert(overflow <= 0, `${name} ${theme} settings scrolls sideways by ${overflow}px`)
      await page.screenshot({ path: `${evidenceDir}/360-${theme}-${name}-settings.png`, fullPage: true })
    }
    await admin.setViewportSize({ width: 1440, height: 900 })
    await openReviewSettings(admin, ws)
    await reviewSwitch(admin).waitFor()
    await admin.waitForTimeout(600)
    await shot(`desktop-${theme}-settings`)
    await admin.setViewportSize({ width: 360, height: 780 })
    await admin.goto(`/${ws}/policies`)
    await admin.getByRole('button', { name: 'New policy' }).first().click()
    await admin.getByRole('dialog', { name: 'Create a policy' }).getByRole('button', { name: 'Publish policy' }).waitFor()
    await admin.waitForTimeout(500)
    await admin.screenshot({ path: `${evidenceDir}/360-${theme}-editor.png` })
  }
  await reviewSwitchOnAndConfirmShot()

  async function reviewSwitchOnAndConfirmShot() {
    await openReviewSettings(admin, ws)
    await reviewSwitch(admin).click()
    await admin.getByText('Policy review turned on').waitFor()
    await reviewSwitch(admin).click()
    const dialogBox = admin.getByRole('alertdialog', { name: 'Turn off policy review?' })
    await dialogBox.getByText('No policies are waiting for approval or rejected').waitFor()
    await admin.waitForTimeout(400)
    await admin.screenshot({ path: `${evidenceDir}/360-dark-confirm.png` })
  }
  await memberContext.close()
})
