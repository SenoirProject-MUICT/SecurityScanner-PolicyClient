// The whole GitHub journey against the local fake GitHub: connect, import, browse, webhooks, sync,
// link, member view, disconnect (history kept), reconnect when already installed, and the ways back that fail.
// Needs the default stack (VERIFY_GITHUB=fake). The UI is real; only github.com is stood in for.
import { execFileSync } from 'node:child_process'
import { assert, createWorkspace, runJourney, signIn, signUp, sql, uniqueUser } from '../lib.mjs'

const root = new URL('../../../../..', import.meta.url).pathname

await runJourney('repositories', async ({ page, shot, record, env, evidenceDir }) => {
  assert(env.VERIFY_GITHUB === 'fake', 'start the stack with the default VERIFY_GITHUB=fake')
  const github = (path, body) => fetch(`${env.VERIFY_GITHUB_URL}/_control/${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) }).then((response) => response.json())
  const db = []
  const read = (label, query) => {
    const rows = sql(query)
    db.push(`-- ${label}\n${query}\n${rows}\n`)
    record('db.txt', db.join('\n'))
    return rows
  }
  // Repository rows live under the Repositories tab; the page opens on pull requests.
  const showRepositories = () => page.getByRole('tab', { name: /^Repositories/ }).click()
  const connect = () => page.getByRole('button', { name: 'Connect GitHub', exact: true })
  // Scoped to the repository list: pull request rows name their repository too.
  const card = (name, target = page) => target.getByRole('region', { name: 'Repositories' }).getByRole('link').filter({ hasText: name })
  // A repository in step with GitHub carries no badge, so "synced" is a row with no exception on it.
  const synced = (name) => card(name).filter({ hasNotText: /Syncing|Sync failed|not counted yet/ })
  const syncMenu = (target = page) => target.getByRole('main').getByRole('button', { name: /^(Synced|Syncing|Not synced|GitHub|\d+ repositor)/ })
  const notice = () => page.getByRole('status', { name: 'Sync problem' })
  const kept = () => page.getByRole('list', { name: 'Disconnected repositories' })
  const disconnect = async (shotName) => {
    const back = page.url()
    await syncMenu().click()
    await page.getByRole('menuitem', { name: 'GitHub settings' }).click()
    await page.getByRole('button', { name: /^Disconnect .+…$/ }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Disconnect octo-verify?' })
    await dialog.getByText('Scanner API keys, until you revoke them').waitFor()
    if (shotName) await shot(shotName)
    await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await connect().waitFor()
    await page.waitForFunction(() => document.activeElement?.hasAttribute('data-github-focus')) // keyboard users are not dropped to the top
    await page.goto(back)
    await connect().waitFor()
  }

  await github('reset')
  const admin = uniqueUser('repo-admin')
  await signUp(page, admin)
  const firstWorkspace = await createWorkspace(page, `First ${admin.name}`)

  // A second, non-default workspace: the round trip through GitHub must come back to this one.
  await page.goto('/')
  await page.getByRole('button', { name: 'Add workspace' }).click()
  await page.getByRole('menuitem', { name: /^Create workspace/ }).click()
  await page.getByLabel('Workspace name').fill(`Second ${admin.name}`)
  await page.getByRole('button', { name: 'Create workspace' }).click()
  // Creating a workspace goes straight into it.
  await page.waitForURL((url) => /^\/[0-9a-f-]{36}\/?$/.test(url.pathname) && !url.pathname.includes(firstWorkspace))
  const workspaceId = new URL(page.url()).pathname.split('/')[1]
  assert(workspaceId !== firstWorkspace, 'expected to be in the second workspace')
  const repositoriesUrl = `/${workspaceId}/repositories`
  const listUrl = `${repositoriesUrl}?view=repositories`

  // --- Connect: one click here, one approval on GitHub ---
  await page.getByRole('link', { name: 'Repository', exact: true }).click()
  // Overview's setup checklist also has a "Connect GitHub" button, so wait for the page first.
  await page.waitForURL((url) => url.pathname === repositoriesUrl)
  await connect().waitFor()
  await shot('not-connected')
  await github('settings', { delayMs: 900 })
  await connect().click()
  await page.getByRole('heading', { name: 'Install Policy Desk' }).waitFor()
  await shot('github-install-page')
  await page.getByRole('button', { name: 'Install on octo-verify' }).click()
  await page.waitForURL((url) => url.pathname === repositoriesUrl)
  // Imports run on the server; each repository is checked on its own row below.
  await page.getByRole('tab', { name: /^Repositories/ }).waitFor()
  await shot('returned-importing')
  await showRepositories()
  for (const name of ['web-app', 'api-service', 'handbook']) await synced(name).waitFor({ timeout: 60_000 })
  await github('settings', { delayMs: 0 })
  assert((await card('web-app').textContent()).includes('3 open'), 'web-app should show its 3 open pull requests')
  assert(!page.url().includes('github='), 'the callback query should be cleared')
  await shot('imported')
  read('connection', `select account_login, status, sync_error is null, last_synced_at is not null from public.repository_connections where workspace_id = '${workspaceId}'`)
  const imported = read('imported rows', `select r.name, count(distinct m.id), count(f.id) from public.repositories r left join public.merge_requests m on m.repository_id = r.id left join public.merge_request_files f on f.merge_request_id = m.id where r.workspace_id = '${workspaceId}' group by r.name order by r.name`)
  assert(imported === 'api-service\t1\t5\nhandbook\t0\t0\nweb-app\t3\t15', `pagination should import every repository, pull request and file, got:\n${imported}`)

  // --- Browse ---
  await card('web-app').click()
  await page.getByText('Rotate session tokens on sign-in').waitFor()
  const repositoryUrl = new URL(page.url()).pathname
  await shot('review-queue')
  await page.getByText('Rotate session tokens on sign-in').click()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  // A file's header shares its path with its "Copy path" button, and may be open already.
  for (const path of [/src\/auth\/session\.ts/, /public\/logo\.png/]) {
    const header = page.getByRole('button', { name: path, expanded: false }).or(page.getByRole('button', { name: path, expanded: true })).first()
    if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  }
  await page.getByText('The diff is not available for this file.').waitFor()
  await shot('pull-request-files')

  // --- Signed webhooks (API-level: on localhost real GitHub cannot deliver these) ---
  await github('open-pull', { account: 'octo-verify', repository: 'web-app', number: 21, title: 'Added by webhook' })
  const forged = await github('webhook', { account: 'octo-verify', repository: 'web-app', event: 'pull_request', action: 'opened', number: 21, secret: 'wrong' })
  assert(forged.status === 401, `a wrongly signed webhook must be rejected, got ${forged.status}`)
  const delivered = await github('webhook', { account: 'octo-verify', repository: 'web-app', event: 'pull_request', action: 'opened', number: 21 })
  assert(delivered.status === 202 && delivered.body.status === 'accepted', `webhook should be accepted, got ${JSON.stringify(delivered)}`)
  const replayed = await github('webhook', { account: 'octo-verify', repository: 'web-app', event: 'pull_request', action: 'opened', number: 21, delivery: delivered.delivery })
  assert(replayed.body.status === 'duplicate', 'a replayed delivery must be ignored')
  await page.goto(repositoryUrl)
  await page.getByText('Added by webhook').waitFor()
  await shot('webhook-pull-request')
  read('webhook delivery', `select event, action, outcome from public.provider_webhook_deliveries where delivery_id = '${delivered.delivery}'`)

  // --- No webhook: Sync now picks up changes, and finds repositories added on GitHub ---
  await github('merge-pull', { account: 'octo-verify', repository: 'web-app', number: 12 })
  await github('add-repository', { account: 'octo-verify', name: 'mobile-app' })
  await page.goto(listUrl)
  await syncMenu().press('Enter')
  await page.getByRole('menuitem', { name: 'Sync now' }).press('Enter')
  await page.getByText('Sync complete').waitFor({ timeout: 60_000 })
  await page.waitForFunction(() => document.activeElement?.textContent?.startsWith('Synced')) // focus stays on the sync menu
  assert(read('merged without webhook', `select m.state from public.merge_requests m join public.repositories r on r.id = m.repository_id where r.workspace_id = '${workspaceId}' and m.number = 12`) === 'merged', 'Sync now should record the merge')
  assert(await card('mobile-app').count() === 0, 'a repository added later waits to be linked')
  await page.getByRole('button', { name: 'Add repositories' }).click()
  const picker = page.getByRole('dialog', { name: 'Choose repositories' })
  await picker.getByRole('checkbox', { name: /mobile-app/ }).check()
  await shot('choose-repositories')
  await picker.getByRole('button', { name: 'Link 1 repository' }).click()
  await synced('mobile-app').waitFor({ timeout: 30_000 })
  await shot('repository-linked')

  // --- The scheduled reconcile job ---
  await github('open-pull', { account: 'octo-verify', repository: 'api-service', number: 30, title: 'Found by reconciliation' })
  const job = execFileSync('bash', ['-c', 'source .verify/run/api.env && cd apps/backend && PYTHONPATH=src .venv/bin/python -m policydesk_api.jobs.reconcile_repositories 2>&1 || true'], { cwd: root, encoding: 'utf8' })
  record('reconcile.log', job.split('\n').filter((line) => /reconcil/i.test(line)).join('\n'))
  // Older runs leave connections the freshly reset fake no longer knows, so only this workspace is asserted.
  assert(read('reconciled', `select title from public.merge_requests where workspace_id = '${workspaceId}' and number = 30`) === 'Found by reconciliation', 'the reconcile job should import the new pull request')

  // --- A member who is not an admin ---
  await page.goto(`/${workspaceId}/team`)
  await page.getByRole('button', { name: /^Join codes/ }).click()
  await page.getByRole('button', { name: 'Create join code' }).click()
  const code = (await page.getByText(/^PD-[A-Z0-9-]+$/).first().innerText()).trim()
  const memberContext = await page.context().browser().newContext({ baseURL: env.VERIFY_WEB_URL, viewport: { width: 1440, height: 900 } })
  const memberPage = await memberContext.newPage()
  const member = uniqueUser('repo-member')
  await signUp(memberPage, member)
  await memberPage.getByRole('button', { name: /Join with a code/ }).click()
  await memberPage.getByLabel('Join code').fill(code)
  await memberPage.getByRole('button', { name: 'Join workspace' }).click()
  await memberPage.getByRole('link', { name: 'Repository', exact: true }).click()
  await memberPage.getByRole('tab', { name: /^Repositories/ }).click()
  await card('web-app', memberPage).waitFor()
  await syncMenu(memberPage).click()
  await memberPage.getByText('Only the workspace owner can connect, sync, or disconnect GitHub.').waitFor()
  assert(await memberPage.getByRole('menuitem').count() === 0, 'a member must not be offered sync actions')
  await memberPage.keyboard.press('Escape')
  for (const name of ['Add repositories', 'Connect GitHub']) assert(await memberPage.getByRole('button', { name }).count() === 0, `a member must not see ${name}`)
  await memberPage.screenshot({ path: `${evidenceDir}/member-view.png`, fullPage: true })
  const refused = await memberPage.evaluate(async ({ api, id }) => {
    const { accessToken } = JSON.parse(localStorage.getItem('policy-desk.api-auth.v1'))
    return (await fetch(`${api}/integrations/github/install-url?workspace_id=${id}`, { headers: { Authorization: `Bearer ${accessToken}` } })).status
  }, { api: env.VERIFY_API_URL, id: workspaceId })
  assert(refused === 403, `the API must refuse a member's connect, got ${refused}`)
  await memberContext.close()

  // --- Disconnect, then connect again while the app is still installed on GitHub ---
  await page.goto(listUrl)
  await disconnect('disconnect-dialog')
  // The repositories stay, detached, so their scans and reviews can still be read. The imported pull requests go.
  assert(read('after disconnect', `select (select count(*) from public.repositories where workspace_id = '${workspaceId}'), (select count(*) from public.repositories where workspace_id = '${workspaceId}' and connection_id is not null), (select count(*) from public.merge_requests where workspace_id = '${workspaceId}')`) === '4\t0\t0', 'disconnect should keep the repositories, detach them and remove imported pull requests')
  await page.getByText('octo-verify is disconnected.').waitFor()
  await kept().getByRole('listitem').filter({ hasText: 'web-app' }).waitFor()
  assert(await kept().getByRole('listitem').count() === 4, 'every kept repository should be listed')
  await shot('disconnected-history')
  await connect().click()
  await page.getByRole('heading', { name: 'Authorize Policy Desk' }).waitFor()
  await shot('already-installed-authorize')
  await page.getByRole('button', { name: 'Authorize Policy Desk' }).click()
  await page.getByRole('heading', { name: /^(Connect octo-verify to this workspace|Which GitHub account is this workspace for)\?$/ }).waitFor()
  await shot('already-installed-choose-account')
  await page.getByRole('button', { name: 'Connect octo-verify' }).click()
  await page.getByRole('tab', { name: /^Repositories/ }).click()
  await synced('web-app').waitFor({ timeout: 60_000 })
  assert(!page.url().includes('token='), 'the choice token should be cleared')
  await shot('already-installed-connected')

  // --- Ways back that do not connect ---
  await disconnect()

  await connect().click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByText('You cancelled on GitHub, so nothing was connected.').waitFor()
  await shot('cancelled-on-github')
  // With everything disconnected, the failure is one line above the kept history.
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await connect().click()
  await page.getByRole('heading', { name: 'Authorize Policy Desk' }).waitFor()

  await github('reset')
  await page.goto(listUrl)
  await connect().click()
  await page.getByRole('button', { name: 'Request install on verify-org' }).click()
  await page.getByText('GitHub sent your request to the organization’s owners.').waitFor()
  await shot('organization-approval-requested')

  await page.goto(`${env.VERIFY_API_URL}/integrations/github/callback?installation_id=1&code=x&state=forged`)
  // A return nobody can verify names no workspace: it lands on the workspaces page, which shows no message for it.
  await page.getByRole('heading', { name: 'Workspaces', level: 1 }).waitFor()
  await shot('unverifiable-return')

  // --- Signed out while away: sign in and land where GitHub was sending you ---
  await page.evaluate(() => localStorage.clear())
  await page.goto(`${repositoriesUrl}?github=error&reason=expired_state`)
  await page.waitForURL(/\/login/)
  await signIn(page, admin)
  await page.waitForURL((url) => url.pathname === repositoriesUrl)
  await page.getByText('The connection request expired after 10 minutes.').waitFor()
  await shot('signed-in-again')

  // --- The first import fails, is explained, and can be retried ---
  await github('reset')
  await github('settings', { failImport: true })
  await page.goto(listUrl)
  await connect().click()
  await page.getByRole('button', { name: 'Install on octo-verify' }).click()
  await notice().getByText('Sync failed.').waitFor({ timeout: 60_000 })
  await shot('first-import-failed')
  await github('settings', { failImport: false })
  await notice().getByRole('button', { name: 'Try again' }).click()
  await showRepositories()
  await synced('web-app').waitFor({ timeout: 60_000 })
  assert(await notice().count() === 0, 'the error should clear after a good sync')
  await shot('first-import-recovered')

  // Suspending and uninstalling on GitHub reach the app through installation webhooks.
  await github('webhook', { account: 'octo-verify', event: 'installation', action: 'suspend' })
  await page.reload()
  await notice().getByText('GitHub suspended this installation.').waitFor()
  await shot('suspended')
  await github('webhook', { account: 'octo-verify', event: 'installation', action: 'deleted' })
  await page.reload()
  await connect().waitFor()
})
