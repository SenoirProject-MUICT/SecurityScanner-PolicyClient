// The in-app updater, end to end, against the throwaway installation (no GitHub, not the verify stack):
//   node update-sim.mjs up && node update-sim.mjs latest v0.4.0
//   cd <installation it prints> && pnpm start          (keep it running)
//   node journeys/app-update.mjs
//   node update-sim.mjs down
// Covers: admin notice and changelog, what's new after updating, access checks, refusal on local changes, a failing migration, a release that
// does not start, and a successful update, all in one `pnpm start`.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { assert, createWorkspace, signUp, uniqueUser } from '../lib.mjs'
import { app, PORTS, PROJECT, setLatest } from '../update-sim.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..')
const evidence = path.join(root, '.verify/evidence', `${new Date().toISOString().replace(/[:.]/g, '-')}-app-update`)
mkdirSync(evidence, { recursive: true })
const web = `http://localhost:${PORTS.web}`
const api = `http://localhost:${PORTS.api}/api/v1`
const LONG = 10 * 60_000

const sql = (query) => execFileSync('docker', ['exec', `supabase_db_${PROJECT}`, 'psql', '-U', 'postgres', '-tAc', query], { encoding: 'utf8' }).trim()
const version = () => JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')).version
const results = []
const ok = (message) => { results.push(message); console.log(`ok    ${message}`) }

const browser = await chromium.launch({ channel: 'chrome', headless: process.env.VERIFY_HEADED !== '1' })
const newPage = async () => (await browser.newContext({ baseURL: web, viewport: { width: 1280, height: 860 } })).newPage()
const page = await newPage()
// The first requests to a freshly started local Supabase can be slow.
page.setDefaultTimeout(90_000)
let step = 0
const shot = async (name) => { step += 1; await page.screenshot({ path: path.join(evidence, `${String(step).padStart(2, '0')}-${name}.png`) }) }
const token = (target) => target.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.api-auth.v1')).accessToken)

// fetch() cannot forge Host or Origin, so the access checks use the http module.
function call(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: PORTS.api, method, path: `/api/v1${url}`, headers: { Host: `localhost:${PORTS.api}`, 'Content-Type': 'application/json', ...headers } }, (response) => {
      let text = ''
      response.on('data', (chunk) => { text += chunk })
      response.on('end', () => resolve({ status: response.statusCode, body: text ? JSON.parse(text) : null }))
    })
    request.on('error', reject)
    request.end(body ? JSON.stringify(body) : undefined)
  })
}

// The sidebar's version button, which an admin sees marked when a release is waiting.
const badge = (version = '') => page.getByRole('button', { name: new RegExp(`Update available${version && `: v${version}`}`) })

/** Opens the changelog from the sidebar, confirms and presses Update. */
async function pressUpdate(tag) {
  await badge().click()
  const dialog = page.getByRole('dialog', { name: `Update to ${tag}` })
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  return dialog
}

async function followUpdate(heading, name) {
  await page.getByRole('heading', { name: /^Updating v/ }).waitFor()
  await page.getByText('Install dependencies', { exact: true }).waitFor({ timeout: LONG })
  await page.waitForTimeout(1500)
  await shot(`${name}-progress`)
  await page.getByRole('heading', { name: heading }).waitFor({ timeout: LONG })
  await shot(`${name}-result`)
  const text = await page.locator('.update-panel').innerText()
  writeFileSync(path.join(evidence, `${name}.txt`), text)
  return text
}

async function backToApp(button) {
  await page.getByRole('button', { name: button }).click()
  await page.getByRole('button', { name: 'Toggle sidebar' }).waitFor({ timeout: 60_000 })
  assert(!page.url().includes('/login'), 'still signed in after the restart')
}

try {
  const admin = uniqueUser('update-admin')
  await signUp(page, admin)
  const workspaceId = await createWorkspace(page, 'Update sim')
  const notice = page.getByRole('listitem').filter({ hasText: 'Update available' })
  await notice.waitFor()
  assert((await notice.innerText()).includes('v0.1.0 → v0.4.0'), 'notice names both versions')
  await badge('0.4.0').waitFor()
  await shot('notice')
  ok('admin sees "Update available: v0.1.0 → v0.4.0" and the sidebar badge')

  await notice.getByRole('button', { name: 'View update' }).click()
  const changelog = page.getByRole('dialog', { name: 'Update to v0.4.0' })
  const listed = await changelog.getByRole('heading', { level: 3 }).allInnerTexts()
  assert(listed.join() === 'v0.4.0,v0.3.0,v0.2.0', `changelog lists every newer release, got ${listed}`)
  await changelog.getByRole('article', { name: 'Version 0.2.0' }).getByText('Database changes').first().waitFor()
  await shot('changelog')
  await changelog.getByRole('button', { name: 'Not now' }).click()
  ok('changelog of every release between v0.1.0 and v0.4.0 before updating')

  await page.goto(`/${workspaceId}/settings`)
  await page.getByText('Version 0.1.0').waitFor()
  await page.getByText('v0.4.0 is available.').waitFor()
  await shot('settings-about')
  ok('Settings → About shows the version')

  // --- Who may update -------------------------------------------------------------------------
  const auth = { Authorization: `Bearer ${await token(page)}` }
  const start = (headers) => call('POST', `/updates?workspace_id=${workspaceId}`, { headers: { ...auth, ...headers }, body: { version: 'v0.4.0' } })
  assert((await start({})).status === 403, 'POST without Origin is refused')
  assert((await start({ Origin: 'https://evil.example' })).status === 403, 'POST from another site is refused')
  assert((await start({ Origin: web, 'X-Forwarded-For': '203.0.113.9' })).status === 403, 'forwarded request is refused')
  assert((await start({ Origin: web, Host: 'rebind.example' })).status === 403, 'foreign Host is refused')
  const forwarded = await call('GET', `/updates?workspace_id=${workspaceId}`, { headers: { ...auth, 'X-Forwarded-For': '203.0.113.9' } })
  assert(forwarded.body.canUpdate === false && forwarded.body.manualSteps.length, 'a remote admin gets manual steps, not the button')
  assert((await call('GET', '/updates/progress', { headers: { 'X-Update-Token': 'guess' } })).status === 404, 'progress needs the token')
  assert((await call('GET', `/updates?workspace_id=${workspaceId}`)).status === 401, 'signed-out requests are refused')
  ok('refused: no Origin, other Origin, forwarded, foreign Host, signed out, wrong progress token')

  const memberPage = await newPage()
  const member = uniqueUser('update-member')
  await signUp(memberPage, member)
  // Setup only: membership is not what is being tested.
  sql(`insert into public.workspace_memberships (workspace_id, user_id, email, display_name, role, status) select '${workspaceId}', id, email, 'Member', 'member', 'active' from auth.users where email='${member.email}'`)
  await memberPage.goto(`/${workspaceId}/settings`)
  await memberPage.reload()
  await memberPage.getByText('Version 0.1.0').waitFor()
  assert(await memberPage.getByText('Update available').count() === 0, 'a member sees no notice')
  const asMember = await call('GET', `/updates?workspace_id=${workspaceId}`, { headers: { Authorization: `Bearer ${await token(memberPage)}` } })
  assert(asMember.status === 403, 'a member is refused by the API')
  await memberPage.context().close()
  ok('a non-admin member sees the version only, and the API answers 403')

  // --- Local changes: refused, nothing stops ---------------------------------------------------
  writeFileSync(path.join(app, 'my-notes.txt'), 'local change\n')
  await page.goto(`/${workspaceId}/settings`)
  const dialog = await pressUpdate('v0.4.0')
  await dialog.getByRole('alert').getByText(/local changes.*my-notes\.txt/).waitFor({ timeout: 60_000 })
  await shot('refused-local-changes')
  assert(version() === '0.1.0', 'nothing changed')
  rmSync(path.join(app, 'my-notes.txt'))
  await dialog.getByRole('button', { name: 'Back' }).click()
  await dialog.getByRole('button', { name: 'Not now' }).click()
  ok('local changes: refused in the dialog with manual steps')

  // --- A migration fails after an earlier one deleted data ---------------------------------------
  const workspaces = sql('select count(*) from public.workspaces')
  const migrations = sql('select count(*) from supabase_migrations.schema_migrations')
  setLatest('v0.5.0') // seen by the API after it restarts
  await pressUpdate('v0.4.0')
  let text = await followUpdate('Update failed. You are still on v0.1.0', 'failed-migration')
  assert(text.includes('v0.1.0 was restored'), 'says what happened')
  assert(version() === '0.1.0', 'code restored')
  assert(sql('select count(*) from public.workspaces') === workspaces, 'data restored')
  assert(sql('select count(*) from supabase_migrations.schema_migrations') === migrations, 'migrations restored')
  await backToApp('Back to the app')
  ok('failed migration: code, data and migration history restored; still signed in')

  // --- The new version does not start -----------------------------------------------------------
  // Wait for the restarted API's own check before changing what the next one will see.
  await badge('0.5.0').waitFor()
  setLatest('v0.2.0')
  await pressUpdate('v0.5.0')
  text = await followUpdate('Update failed. You are still on v0.1.0', 'failed-start')
  assert(text.includes('v0.5.0 did not start. v0.1.0 was restored.'), 'says the new version did not start')
  assert(version() === '0.1.0' && sql('select count(*) from supabase_migrations.schema_migrations') === migrations, 'code and database restored')
  await backToApp('Back to the app')
  ok('release that cannot start: previous version restored and restarted')

  // --- Success ----------------------------------------------------------------------------------
  await pressUpdate('v0.2.0')
  await followUpdate('Updated to v0.2.0', 'success')
  // The reload opens "What's new" by itself, over the app.
  await page.getByRole('button', { name: 'Continue' }).click()
  const whatsNew = page.getByRole('dialog', { name: 'What’s new' })
  await whatsNew.getByRole('article', { name: 'Version 0.2.0' }).getByText('Installed').waitFor()
  await shot('whats-new')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Toggle sidebar' }).waitFor()
  assert(!page.url().includes('/login'), 'still signed in after the restart')
  ok('after the update, "What’s new" opens once with the installed release')
  await page.goto(`/${workspaceId}/settings`)
  await page.getByText('Version 0.2.0').waitFor()
  await page.getByText('You have the latest release.').waitFor()
  await page.getByRole('button', { name: /^Version v0\.2\.0\./ }).waitFor()
  assert(await badge().count() === 0, 'the badge is gone')
  assert(await whatsNew.count() === 0, 'what’s new is not shown a second time')
  await shot('updated')
  assert(sql("select to_regclass('public.sim_marker')") === 'sim_marker', 'the new migration is applied')
  assert(sql('select count(*) from public.workspaces') === workspaces, 'data kept')
  const info = await call('GET', `/updates?workspace_id=${workspaceId}`, { headers: { Authorization: `Bearer ${await token(page)}` } })
  assert(info.body.currentVersion === '0.2.0', 'the API runs the new version')
  ok('success: v0.2.0 running (web and API), migration applied, data kept')

  writeFileSync(path.join(evidence, 'RESULT'), `PASS\n${results.join('\n')}\n`)
  console.log(`PASS app-update evidence=${evidence}`)
} catch (error) {
  await shot('failure').catch(() => {})
  writeFileSync(path.join(evidence, 'RESULT'), `FAIL\n${error.stack}\n`)
  console.error(`FAIL app-update evidence=${evidence}\n${error.stack}`)
  process.exitCode = 1
} finally {
  await browser.close()
}
