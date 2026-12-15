// Connect GitHub from inside the app (App-manifest flow) against the fake GitHub: an owner starts it,
// "creates" the App on the fake GitHub page, lands back on the API callback, and the stored App then
// authenticates. A stranger, a replayed link and a second connect without confirmation are refused.
// Needs `VERIFY_GITHUB=manifest .claude/skills/verify/scripts/up.sh`.
import { assert, createWorkspace, runJourney, signUp, uniqueUser } from '../lib.mjs'

const token = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.api-auth.v1')).accessToken)

await runJourney('github-app-connect', async ({ page, shot, record, env }) => {
  assert(env.VERIFY_GITHUB === 'manifest', 'start the stack with VERIFY_GITHUB=manifest')
  const owner = uniqueUser('app-owner')
  await signUp(page, owner)
  const workspaceId = await createWorkspace(page, `GitHub app ${owner.name}`)
  const call = async (method, path, body) => {
    const response = await fetch(`${env.VERIFY_API_URL}${path}`, { method, headers: { Authorization: `Bearer ${await token(page)}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), redirect: 'manual' })
    return { status: response.status, headers: response.headers, text: await response.text() }
  }

  const before = JSON.parse((await call('GET', `/integrations/github/app/status?workspace_id=${workspaceId}`)).text)
  assert(before.configured === false && before.canManage === true, `nothing connected yet: ${JSON.stringify(before)}`)

  const started = await call('POST', '/integrations/github/app/manifest', { workspaceId, target: 'personal' })
  assert(started.status === 200, started.text)
  const { postUrl, manifest } = JSON.parse(started.text)
  record('manifest.json', manifest)
  assert(JSON.stringify(manifest.default_permissions) === JSON.stringify({ metadata: 'read', pull_requests: 'write', contents: 'write', checks: 'write', statuses: 'read', actions: 'read' }), 'the app asks for exactly these permissions')

  // What the UI does: POST the manifest to GitHub from the browser.
  await page.goto(env.VERIFY_GITHUB_URL)
  await page.evaluate(([action, json]) => {
    const form = Object.assign(document.createElement('form'), { method: 'post', action })
    form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'manifest', value: json }))
    document.body.append(form)
    form.submit()
  }, [postUrl, JSON.stringify(manifest)])
  await page.getByRole('button', { name: 'Create GitHub App' }).waitFor()
  await shot('github-confirm')
  const callback = page.waitForResponse((response) => response.url().includes('/integrations/github/app/callback'))
  await page.getByRole('button', { name: 'Create GitHub App' }).click()
  const landed = await callback
  const link = landed.url()
  assert(landed.status() === 302, `the callback should redirect, got ${landed.status()}`)
  await page.waitForURL(/\/apps\/policy-desk-verify\/installations\/new/)
  await shot('install-step')

  const after = JSON.parse((await call('GET', `/integrations/github/app/status?workspace_id=${workspaceId}`)).text)
  record('status.json', after)
  assert(after.configured && after.source === 'in_app' && after.appSlug === 'policy-desk-verify', JSON.stringify(after))
  assert(!/PRIVATE KEY|fake-verify-client-secret|fake-verify-webhook-secret/.test(JSON.stringify(after)), 'status must carry no secret')
  // The stored credentials sign a real app token the fake accepts.
  const installUrl = await call('GET', `/integrations/github/install-url?workspace_id=${workspaceId}`)
  assert(installUrl.status === 200, `the stored app should authenticate: ${installUrl.status} ${installUrl.text}`)

  // The spent link does nothing a second time.
  const replay = await fetch(link, { redirect: 'manual' })
  assert(replay.status === 302 && /github_app=error&reason=invalid_state/.test(replay.headers.get('location')), 'a replayed link is refused')
  assert((await call('POST', '/integrations/github/app/manifest', { workspaceId, target: 'personal' })).status === 409, 'connecting again needs confirmation')

  // Someone who owns another workspace but does not belong to this one may not connect (own browser context: sessions are per origin).
  const strangerContext = await page.context().browser().newContext({ baseURL: env.VERIFY_WEB_URL })
  const reviewerPage = await strangerContext.newPage()
  const reviewer = uniqueUser('app-stranger')
  await signUp(reviewerPage, reviewer)
  await createWorkspace(reviewerPage, `Stranger ${reviewer.name}`)
  const refused = await fetch(`${env.VERIFY_API_URL}/integrations/github/app/manifest`, { method: 'POST', headers: { Authorization: `Bearer ${await token(reviewerPage)}`, 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, target: 'personal', confirmReplace: true }) })
  assert(refused.status === 403, `a non-member who owns another workspace is refused, got ${refused.status}`)
  await strangerContext.close()
})
