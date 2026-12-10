// Keyboard-only regressions for the web client: focus ring, arrow keys, Escape and focus return. Runs against a mock-mode dev server,
// so it needs neither the API nor Supabase:
//   VITE_DATA_MODE=mock pnpm --filter @policydesk/client exec vite --port 5391 --strictPort
//   UI_URL=http://localhost:5391 node journeys/ui-keyboard.mjs
import { chromium } from 'playwright-core'

const baseURL = process.env.UI_URL ?? 'http://localhost:5391'
const now = new Date().toISOString()
const hash = (value) => { let r = 2166136261; for (const c of value) r = Math.imul(r ^ c.charCodeAt(0), 16777619); return (r >>> 0).toString(36) }
const admin = { id: 'mock-demo-user', name: 'Alex Morgan', email: 'alex@zentra.demo' }
const WS = `mock-workspace-${hash(admin.id)}`
const day = (offset) => { const d = new Date(Date.now() + offset * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const longName = 'Unbroken_policy_name_'.repeat(4).slice(0, 80)
const longLabel = 'Extraordinarily-long-label-name1'

const member = (id, workspaceId, role) => ({ id, workspaceId, userId: admin.id, email: admin.email, name: admin.name, role, status: 'active', isDefault: id === 'm1', createdAt: now })
const policy = (id, name, status, extra = {}) => ({ id, workspaceId: WS, name, description: 'x'.repeat(200), labels: [longLabel, 'Security'], status, effectiveFrom: day(-1), effectiveUntil: day(5), ownerId: admin.id, createdBy: admin.name, createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null, ...extra })
const seed = {
  'policy-desk.mock-auth.v1': admin,
  'policy-desk.mock-workspaces.v1': { workspaces: [{ id: WS, name: 'Acme Security', createdAt: now, policyReviewEnabled: true }, { id: 'second', name: 'Second team', createdAt: now }], members: [member('m1', WS, 'admin'), member('m2', 'second', 'admin')], joinCodes: [] },
  'policy-desk.policies.v2': [policy('long', longName, 'active'), policy('pending', 'Accessible design', 'pending')],
  'policy-desk.labels.v1': [longLabel, 'Security'].map((name, i) => ({ id: `l${i}`, workspaceId: WS, name, ownerId: admin.id, createdBy: 'Zentra', createdAt: now })),
}

const browser = await chromium.launch({ channel: 'chrome', headless: process.env.VERIFY_HEADED !== '1' })
const failures = []
const consoleProblems = new Set()

async function check(name, { width = 1440, height = 900 }, body) {
  const context = await browser.newContext({ baseURL, viewport: { width, height } })
  context.setDefaultTimeout(5000)
  await context.addInitScript((data) => {
    if (sessionStorage.getItem('seeded')) return
    for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value))
    sessionStorage.setItem('seeded', '1')
  }, seed)
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleProblems.add(m.text().slice(0, 160)) })
  page.on('pageerror', (e) => consoleProblems.add(e.message))
  try { await body(page); console.log(`ok    ${name}`) }
  catch (error) { failures.push(name); console.log(`FAIL  ${name}: ${error.message.split('\n')[0]}`) }
  finally { await context.close() }
}

async function go(page, path) {
  await page.goto(`/${WS}${path}`)
  await page.locator('.topbar').waitFor()
  await page.locator('[data-slot="skeleton"], .page-loading').first().waitFor({ state: 'detached', timeout: 8000 })
  await page.waitForTimeout(500) // let the route and workspace transitions settle
}
const expect = (condition, message) => { if (!condition) throw new Error(message) }
const rect = (locator) => locator.evaluate((el) => el.getBoundingClientRect().toJSON())
const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1


const focused = (page) => page.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? '' : (e.getAttribute('aria-label') || e.labels?.[0]?.textContent || e.textContent || '').trim() })
const button = (page, name) => page.getByRole('button', { name, exact: true }).first()
async function press(page, key, wait = 500) { await page.keyboard.press(key); await page.waitForTimeout(wait) }
async function open(page, name) { await button(page, name).focus(); await press(page, 'Enter', 700) }
async function expectFocus(page, text) { const now = await focused(page); expect(now.includes(text), `focus is on "${now.slice(0, 40)}", expected "${text}"`) }

for (const theme of ['light', 'dark']) {
  await check(`every Tab stop has a solid focus ring (${theme})`, {}, async (page) => {
    await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
    const bare = []
    for (const path of ['', '/policies', '/policies/pending', '/repositories', '/labels', '/team', '/assistant', '/workspace-management']) {
      await go(page, path)
      for (let i = 0; i < 60; i++) {
        await press(page, 'Tab', 30)
        const stop = await page.evaluate(() => {
          const el = document.activeElement
          if (!el || el === document.body || el.dataset.seen) return null
          el.dataset.seen = '1'
          const ringed = [el, el.closest('.library-search, .chat-composer')].some((node) => node && getComputedStyle(node).outlineStyle === 'solid' && parseFloat(getComputedStyle(node).outlineWidth) >= 2)
          return { ringed, name: `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24)}` }
        })
        if (!stop) break
        if (!stop.ringed) bare.push(`${path || '/'} ${stop.name}`)
      }
    }
    expect(!bare.length, `no ring: ${bare.slice(0, 4).join('; ')}${bare.length > 4 ? ` (+${bare.length - 4})` : ''}`)
  })
}

await check('status filter works with the arrow keys', {}, async (page) => {
  await go(page, '/policies')
  await page.getByRole('group', { name: 'Filter by status' }).getByRole('button', { name: 'All', exact: true }).focus()
  await press(page, 'ArrowRight'); await press(page, 'Enter')
  expect(/status=active/.test(page.url()), 'no status was chosen')
})

for (const [name, path, trigger] of [['search', '', 'Search policies'], ['reject', '/policies/pending', 'Reject']]) {
  await check(`Escape from the ${name} dialog returns focus to its button`, {}, async (page) => {
    await go(page, path)
    await open(page, trigger)
    await press(page, 'Escape', 900)
    await expectFocus(page, trigger)
  })
}

await check('Escape from the join dialog returns focus to its button', {}, async (page) => {
  await page.goto('/')
  await open(page, 'Join with code')
  await press(page, 'Escape', 900)
  await expectFocus(page, 'Join with code')
})

await check('closing the label picker stays inside the policy editor', {}, async (page) => {
  await go(page, '')
  await open(page, 'Create policy')
  await page.locator('.label-select-trigger').focus()
  await press(page, 'Enter'); await press(page, 'Escape', 800)
  expect(await page.evaluate(() => document.activeElement?.classList.contains('label-select-trigger')), `focus is on "${await focused(page)}"`)
})

await check('paging to the last page keeps focus on Next', {}, async (page) => {
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('filled')) return
    const [first] = JSON.parse(localStorage.getItem('policy-desk.policies.v2'))
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ ...first, id: `${id}-${i}`, name: `Policy ${i}` }))))
    sessionStorage.setItem('filled', '1')
  }, 'page')
  await go(page, '/policies')
  await page.getByRole('button', { name: /^Next/ }).focus()
  await press(page, 'Enter')
  await expectFocus(page, 'Next')
})

await check('removing a label leaves focus on the page', {}, async (page) => {
  await page.addInitScript(() => localStorage.setItem('policy-desk.policies.v2', '[]'))
  await go(page, '/labels')
  await open(page, 'Remove Security')
  await page.getByRole('dialog').getByRole('button', { name: 'Remove label' }).focus()
  await press(page, 'Enter', 2000)
  await expectFocus(page, 'Label name')
})

await check('Tab past the profile menu closes it', {}, async (page) => {
  await go(page, '')
  await page.getByLabel('Open profile menu').focus()
  await press(page, 'Enter')
  for (let i = 0; i < 5; i++) await press(page, 'Tab', 60)
  expect(!await page.locator('.profile-menu').evaluate((el) => el.open), 'menu is still open')
})

await check('one Escape closes the phone sidebar', { width: 375 }, async (page) => {
  await go(page, '')
  await open(page, 'Toggle sidebar')
  await press(page, 'Escape', 900)
  expect(await page.getByRole('dialog').count() === 0, 'sidebar is still open')
})

await check('Escape closes the account menu before the phone sidebar', { width: 375 }, async (page) => {
  await go(page, '')
  await open(page, 'Toggle sidebar')
  await page.getByLabel('Open profile menu').focus()
  await press(page, 'Enter')
  await press(page, 'Tab')
  await press(page, 'Escape', 600)
  expect(!await page.locator('.profile-menu').evaluate((el) => el.open), 'menu is still open')
  expect(await page.getByRole('dialog').count() === 1, 'sidebar closed with the menu')
  await expectFocus(page, 'Open profile menu')
})

await check('collapsed sidebar names its icons and marks the current page', {}, async (page) => {
  await go(page, '/repositories')
  await press(page, 'ControlOrMeta+b', 600)
  const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Code review' })
  expect(await link.getAttribute('aria-current') === 'page', 'current page is not announced')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Team' }).focus()
  await press(page, 'Shift+Tab', 900)
  await expectFocus(page, 'Code review')
  expect(await page.locator('.ui-tooltip').filter({ hasText: 'Code review' }).isVisible(), 'no tooltip')
})

await check('the created join code can be copied by name', {}, async (page) => {
  await go(page, '/team')
  await open(page, 'Create join code')
  await page.getByRole('button', { name: 'Create code' }).focus()
  await press(page, 'Enter', 2000)
  await expectFocus(page, 'Copy code')
})

await check('an edited display name can be saved', {}, async (page) => {
  await go(page, '/settings')
  await page.getByLabel('Display name').focus()
  await press(page, 'End', 50)
  await page.keyboard.type(' Jr', { delay: 40 })
  await press(page, 'Enter', 2000)
  const name = await page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.mock-auth.v1')).name)
  expect(name === 'Alex Morgan Jr', `stored name is "${name}"`)
})

await browser.close()
console.log(failures.length ? `FAIL ui-keyboard (${failures.length} failing)` : 'PASS ui-keyboard')
process.exitCode = failures.length ? 1 : 0
