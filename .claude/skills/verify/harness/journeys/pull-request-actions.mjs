// Checks on a pull request, and merging, closing, and reopening it, against the local fake GitHub.
// Writes are only ever exercised here: never point this journey at the real GitHub.
// Needs the default stack (VERIFY_GITHUB=fake).
import { assert, createWorkspace, runJourney, signUp, sql, uniqueUser } from '../lib.mjs'

await runJourney('pull-request-actions', async ({ page, shot, record, env, evidenceDir }) => {
  assert(env.VERIFY_GITHUB === 'fake', 'start the stack with the default VERIFY_GITHUB=fake')
  const github = (path, body) => fetch(`${env.VERIFY_GITHUB_URL}/_control/${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) }).then((response) => response.json())
  const db = []
  const read = (label, query) => {
    const rows = sql(query)
    db.push(`-- ${label}\n${query}\n${rows}\n`)
    record('db.txt', db.join('\n'))
    return rows
  }
  const pull = (number, set, repository = 'web-app') => github('pull', { account: 'octo-verify', repository, number, set })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const disabled = async (name) => (await button(name).getAttribute('aria-disabled')) === 'true' || (await button(name).isDisabled())
  const text = (value) => page.getByText(value).first().waitFor()
  const check = (name) => page.getByRole('listitem').filter({ hasText: name })

  await github('reset')
  const admin = uniqueUser('pr-admin')
  await signUp(page, admin)
  const workspaceId = await createWorkspace(page, `PR ${admin.name}`)
  await page.getByRole('link', { name: 'Code review' }).click()
  // The overview has its own "Connect GitHub" step, so wait for this page before clicking.
  await page.getByRole('heading', { level: 1, name: 'Code review' }).waitFor()
  await button('Connect GitHub').click()
  await button('Install on octo-verify').click()
  for (const name of ['web-app', 'api-service']) await page.getByRole('link').filter({ hasText: name }).filter({ hasNotText: /Syncing|not counted yet/ }).waitFor({ timeout: 60_000 })
  const row = (number) => read(`pull ${number}`, `select m.state, m.checks_state from public.merge_requests m join public.repositories r on r.id = m.repository_id where r.workspace_id = '${workspaceId}' and m.number = ${number}`)

  // --- The queue says which pull requests are failing or still running ---
  await page.getByRole('link').filter({ hasText: 'web-app' }).click()
  await page.getByRole('link').filter({ hasText: 'Rotate session tokens' }).getByText('Checks running').waitFor()
  await page.getByRole('link').filter({ hasText: 'Remove the legacy export' }).getByText('Checks failed').waitFor()
  const repositoryUrl = new URL(page.url()).pathname
  await shot('queue-check-state')
  const open = async (title) => {
    await page.goto(repositoryUrl)
    await page.getByRole('link').filter({ hasText: title }).click()
    await page.getByRole('heading', { name: 'Checks' }).waitFor()
  }

  // --- Every check, with status, duration, and a link ---
  await open('Rotate session tokens')
  await check('Lint and build').getByText('Successful · 1m 14s').waitFor()
  await check('Unit tests').getByText(/In progress · \d/).waitFor()
  await check('Deploy preview').getByText('Queued').waitFor()
  await check('ci/security-scan').getByText('Commit status · No findings').waitFor()
  assert(await check('Unit tests').getByText('Required').count() === 1, 'required checks are marked')
  assert(/\/actions\/runs\/\d+\/job\/\d+$/.test(await check('Unit tests').getByRole('link').getAttribute('href')), 'each check links to its job')
  await text('Checks running: ')
  await text('updates automatically')

  // --- No GitHub authorization yet: no way to act, and nothing is done as the App ---
  await text('authorize your own GitHub account')
  assert(await button('Merge…').count() === 0, 'merge is not offered before authorizing')
  await shot('needs-authorization')
  await button('Authorize GitHub').click()
  await page.getByRole('heading', { name: 'Authorize Policy Desk' }).waitFor()
  await button('Authorize Policy Desk').click()
  await text('GitHub authorized')
  await text('@mona-reviewer')
  assert(!page.url().includes('github_link'), 'the one-time code is removed from the address')
  assert(read('stored token is encrypted', `select count(*), bool_or(access_token like 'ghu_%'), bool_or(refresh_token like 'ghr_%') from public.github_user_links where github_login = 'mona-reviewer' and user_id in (select user_id from public.workspace_memberships where workspace_id = '${workspaceId}')`) === '1\tf\tf', 'the token is stored encrypted')

  // --- Blocked while a required check runs, then unblocks by itself ---
  await text('Waiting for required checks: Unit tests.')
  assert(await disabled('Merge…'), 'merge is disabled while a required check runs')
  await shot('checks-running-merge-blocked')
  const checks = (await github('state')).installations[0].repositories[0].pulls[0].checks
  await pull(12, { checks: checks.map((item) => item.kind === 'run' ? { ...item, status: 'COMPLETED', conclusion: 'SUCCESS', seconds: item.seconds || 33 } : item) })
  await text('Checks passed: ')
  assert(!(await disabled('Merge…')), 'merge is enabled once checks pass, without a reload')
  await shot('ready-to-merge')

  // --- Merge: a commit pushed after the page was read is never merged unseen ---
  await button('Merge…').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Commit title').waitFor()
  await pull(12, { sha: 'a'.repeat(40) })
  await dialog.getByRole('button', { name: 'Merge pull request' }).click()
  await dialog.getByText(/Head branch was modified|New commits were pushed/).first().waitFor()
  await shot('merge-refused-new-commits')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.reload()
  await text('aaaaaaa')
  await button('Merge…').click()
  await dialog.getByLabel('Merge method').click()
  for (const name of ['Create a merge commit', 'Squash and merge', 'Rebase and merge']) await page.getByRole('option', { name }).waitFor()
  await page.getByRole('option', { name: 'Rebase and merge' }).click()
  await dialog.getByText('Rebasing keeps each commit’s own message.').waitFor()
  await dialog.getByLabel('Merge method').click()
  await page.getByRole('option', { name: 'Squash and merge' }).click()
  await dialog.getByLabel('Commit title').fill('Rotate sessions (edited title)')
  await dialog.getByLabel('Commit message').fill('Edited message.')
  await shot('merge-dialog')
  await dialog.getByRole('button', { name: 'Squash and merge' }).click()
  await text('Pull request merged')
  await text('This pull request has been merged.')
  assert(row(12).startsWith('merged'), 'the imported pull request is now merged')
  await page.waitForFunction(() => document.activeElement?.id === 'merged-notice') // keyboard users are not dropped to the top
  let writes = (await github('state')).writes
  assert(JSON.stringify(writes) === JSON.stringify([{ action: 'merge', repository: 'web-app', number: 12, by: 'mona-reviewer', method: 'squash', title: 'Rotate sessions (edited title)', message: 'Edited message.' }]), `one squash merge by the person, got ${JSON.stringify(writes)}`)
  await shot('merged')

  // --- Failing required check, then close and reopen ---
  await open('Remove the legacy export')
  await text('Required checks are failing: Unit tests.')
  assert(await disabled('Merge…'), 'merge is disabled with a failing required check')
  await button('Close pull request').click()
  await page.getByRole('alertdialog').getByText('without merging it').waitFor()
  await shot('close-confirmation')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Close pull request' }).click()
  await button('Reopen pull request').waitFor()
  assert(row(15).startsWith('closed'), 'closed')
  await page.waitForFunction(() => document.activeElement?.id === 'reopen-pull-request')
  await button('Reopen pull request').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reopen pull request' }).click()
  await button('Close pull request').waitFor()
  assert(row(15).startsWith('open'), 'reopened')
  await page.waitForFunction(() => document.activeElement?.id === 'close-pull-request')
  await pull(15, { branchDeleted: true, state: 'closed', closedAt: new Date().toISOString() })
  await page.reload()
  await button('Reopen pull request').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reopen pull request' }).click()
  await page.getByRole('alertdialog').getByText('The head branch was deleted.').waitFor()
  await shot('reopen-refused')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
  writes = (await github('state')).writes
  assert(writes.map((item) => item.action).join() === 'merge,close,reopen', `close then reopen, got ${JSON.stringify(writes)}`)

  // --- Every other reason merging can be unavailable ---
  await open('Draft: new billing screen')
  await text('This is a draft.')
  await page.goto('/' + workspaceId + '/repositories')
  await page.getByRole('link').filter({ hasText: 'api-service' }).click()
  await page.getByRole('link').filter({ hasText: 'Rate limit the join-code endpoint' }).click()
  await page.getByRole('heading', { name: 'Checks' }).waitFor()
  const limitUrl = page.url()
  const rate = (set) => pull(7, set, 'api-service')
  for (const [set, reason] of [
    [{ mergeable: 'CONFLICTING' }, 'This branch has conflicts with main.'],
    [{ mergeable: 'MERGEABLE', reviewDecision: 'REVIEW_REQUIRED' }, 'Branch protection requires an approving review'],
    [{ reviewDecision: 'CHANGES_REQUESTED' }, 'A reviewer requested changes'],
  ]) {
    await rate(set)
    await page.reload()
    await text(reason)
    assert(await disabled('Merge…'), `merge disabled: ${reason}`)
  }
  await rate({ reviewDecision: null })
  await github('settings', { userPermission: 'READ' })
  await page.reload()
  await text('@mona-reviewer does not have write access to this repository.')
  assert(await disabled('Merge…') && await disabled('Close pull request'), 'read access can change nothing')
  await shot('read-access-only')

  // --- GitHub's own refusal is shown as it is ---
  await github('settings', { userPermission: 'WRITE', refuseWith: 'At least 1 approving review is required by reviewers with write access.' })
  await page.reload()
  await button('Merge…').click()
  await dialog.getByRole('button', { name: 'Merge pull request' }).click()
  await dialog.getByText('At least 1 approving review is required').waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await github('settings', { refuseWith: '' })

  // --- Webhooks keep the queue's summary current on hosted setups ---
  const broken = [{ kind: 'run', name: 'Lint and build', workflow: 'CI', status: 'COMPLETED', conclusion: 'FAILURE', required: true, seconds: 5 }]
  for (const [event, action] of [['check_run', 'completed'], ['status', undefined]]) {
    sql(`update public.merge_requests set checks_state = null where workspace_id = '${workspaceId}' and number = 7`)
    await rate({ checks: broken })
    const delivered = await github('webhook', { account: 'octo-verify', repository: 'api-service', number: 7, event, action })
    assert(delivered.body.status === 'accepted', `${event} webhook accepted, got ${JSON.stringify(delivered.body)}`)
    for (let i = 0; i < 40 && row(7) !== 'open\tfailure'; i += 1) await page.waitForTimeout(250)
    assert(row(7) === 'open\tfailure', `${event} webhook updates the check summary`)
  }

  // --- The App has not been granted the new permissions yet ---
  const old = { metadata: 'read', pull_requests: 'read' }
  await github('installation', { account: 'octo-verify', set: { permissions: old } })
  await page.waitForTimeout(21_000) // the API caches permissions briefly
  await page.goto(limitUrl)
  await text('An owner of octo-verify has to approve')
  await text('Missing: Checks: Read-only, Commit statuses: Read-only, Pull requests: Read and write, Contents: Read and write.')
  await text('The GitHub App is not yet allowed to read checks')
  assert(await disabled('Merge…') && await disabled('Close pull request'), 'nothing is offered without the permissions')
  assert((await page.getByRole('link', { name: 'Review permissions on GitHub' }).getAttribute('href')).includes('/settings/installations/'), 'links to the installation to approve')
  await shot('permissions-awaiting-owner')
  await github('settings', { appPermissions: old })
  await page.waitForTimeout(21_000)
  await page.reload()
  await text('Whoever runs PolicyDesk has to add these')
  await shot('permissions-missing-on-app')
  await github('settings', { appPermissions: { ...old, pull_requests: 'write', contents: 'write', checks: 'read', statuses: 'read' } })
  await github('installation', { account: 'octo-verify', set: { permissions: { ...old, pull_requests: 'write', contents: 'write', checks: 'read', statuses: 'read' } } })
  await page.waitForTimeout(21_000)
  await page.reload()
  await check('Lint and build').waitFor()

  // --- Short-lived tokens are refreshed; revoked ones ask for authorization again ---
  await button('Stop using this account').click()
  await button('Authorize GitHub').waitFor()
  await github('settings', { tokenLifetime: 30 })
  await button('Authorize GitHub').click()
  await button('Authorize Policy Desk').click()
  await text('@mona-reviewer')
  const issued = (await github('state')).tokensIssued
  await page.reload()
  await text('@mona-reviewer')
  assert((await github('state')).tokensIssued > issued, 'an expiring token is refreshed')
  await github('revoke-user-tokens')
  await page.reload()
  await button('Authorize GitHub').waitFor()
  await github('settings', { tokenLifetime: 28800 })

  // --- One person's approval cannot be attached to another person's sign-in ---
  await page.goto('/' + workspaceId + '/team')
  await page.getByRole('button', { name: /^Join codes/ }).click()
  await button('Create join code').click()
  const code = (await page.getByText(/^PD-[A-Z0-9-]+$/).first().innerText()).trim()
  const memberContext = await page.context().browser().newContext({ baseURL: env.VERIFY_WEB_URL, viewport: { width: 1440, height: 900 } })
  const member = await memberContext.newPage()
  const memberUser = uniqueUser('pr-member')
  await signUp(member, memberUser)
  await member.getByRole('button', { name: /Join with a code/ }).click()
  await member.getByLabel('Join code').fill(code)
  await member.getByRole('button', { name: 'Join workspace' }).click()
  await member.getByRole('link', { name: 'Code review' }).waitFor()
  // The admin starts authorizing but the link is never completed; the member opens that same return link.
  let approval = null
  await page.route(/\/integrations\/github\/user$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    approval = route.request().postDataJSON()
    return route.abort()
  })
  await page.goto(limitUrl)
  await button('Authorize GitHub').click()
  await button('Authorize Policy Desk').click()
  for (let i = 0; i < 40 && !approval; i += 1) await page.waitForTimeout(250)
  assert(approval, 'captured the approval')
  const returned = `${limitUrl}?${new URLSearchParams({ github_link_code: approval.code, github_link_state: approval.state })}`
  await member.goto(returned)
  await member.getByText('This GitHub approval was started by a different Policy Desk sign-in.').waitFor()
  await member.getByRole('button', { name: 'Authorize GitHub' }).waitFor()
  await member.screenshot({ path: `${evidenceDir}/member-cannot-take-over.png`, fullPage: true })
  assert(read('no link was made', `select count(*) from public.github_user_links where user_id in (select user_id from public.workspace_memberships where workspace_id = '${workspaceId}')`) === '0', 'no account linked')
  await memberContext.close()

  assert((await github('state')).botWrites === 0, 'nothing was ever written with the App’s own token')
})
