// Layout and interaction regressions for the web client. Runs against a mock-mode dev server,
// so it needs neither the API nor Supabase:
//   VITE_DATA_MODE=mock pnpm --filter @policydesk/client exec vite --port 5391 --strictPort
//   UI_URL=http://localhost:5391 node journeys/ui-regressions.mjs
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

for (const width of [375, 820, 1100, 1440]) {
  await check(`no page scrolls sideways at ${width}px`, { width }, async (page) => {
    const wide = []
    for (const path of ['', '/policies', '/policies/long', '/labels', '/team', '/workspace-management']) {
      await go(page, path)
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
      if (scrollWidth > width) wide.push(`${path || '/'}=${scrollWidth}`)
    }
    expect(!wide.length, `too wide: ${wide.join(' ')}`)
  })
}

await check('phone keeps search in a one-row top bar and the account menu in the drawer', { width: 375 }, async (page) => {
  await go(page, '/policies')
  expect(await page.getByRole('button', { name: 'Search policies' }).isVisible(), 'search is hidden')
  expect((await rect(page.locator('.topbar'))).height <= 66, 'top bar wrapped')
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /^Workspace menu/ }).click()
  expect(await page.getByRole('menuitem', { name: 'Sign out' }).isVisible(), 'account menu is not usable')
})

await check('phone sidebar closes after navigating', { width: 375 }, async (page) => {
  await go(page, '')
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await page.getByRole('dialog').getByRole('link', { name: 'Labels' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
})

await check('tablet approval buttons do not cover the approval text', { width: 820 }, async (page) => {
  await go(page, '/policies/pending')
  const [text, button] = [await rect(page.locator('.approval-state-copy')), await rect(page.getByRole('button', { name: 'Reject' }))]
  expect(!overlaps(text, button) && text.width > 240, `text column is ${Math.round(text.width)}px beside the buttons`)
})

await check('tablet workspace preview does not cover the name field', { width: 820 }, async (page) => {
  await go(page, '/workspace-management')
  const [input, card] = [await rect(page.getByLabel('Workspace name')), await rect(page.locator('.workspace-settings-preview-card'))]
  expect(!overlaps(input, card) && input.width > 200, `input ${Math.round(input.width)}px wide`)
})

await check('policy dialog fits a short laptop screen', { width: 1280, height: 720 }, async (page) => {
  await go(page, '/policies/long')
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.waitForTimeout(400)
  const box = await rect(page.getByRole('dialog'))
  expect(box.top >= 0 && box.bottom <= 720, `dialog spans ${Math.round(box.top)}..${Math.round(box.bottom)}`)
})

await check('calendar shows the whole week and one-line month picker', { width: 1280 }, async (page) => {
  await go(page, '')
  const overflow = await page.locator('.schedule-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow <= 1, `calendar is cut off by ${overflow}px`)
  const picker = await page.getByRole('combobox', { name: 'Schedule month' }).evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(picker <= 1, 'month picker wraps its chevron')
})

await check('invite dialog reopens empty', {}, async (page) => {
  await go(page, '/team')
  await page.getByRole('button', { name: 'Invite member' }).click()
  await page.getByLabel('Email address').fill(admin.email)
  await page.getByRole('button', { name: 'Send invitation' }).click()
  await page.getByRole('dialog').getByRole('alert').waitFor()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Invite member' }).click()
  expect(await page.getByLabel('Email address').inputValue() === '', 'old email is still there')
  expect(await page.getByRole('dialog').getByRole('alert').count() === 0, 'old error is still there')
})

await check('label edit dialog forgets an abandoned edit', {}, async (page) => {
  await go(page, '/labels')
  await page.getByRole('button', { name: 'Edit Security' }).click()
  await page.getByRole('dialog').getByLabel('Label name').fill('S')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Edit Security' }).click()
  expect(await page.getByRole('dialog').getByLabel('Label name').inputValue() === 'Security', 'abandoned text came back')
})

await check('Enter on a label’s policy count browses instead of editing', {}, async (page) => {
  await go(page, '/labels')
  await page.getByRole('button', { name: /^2 policies/ }).first().press('Enter')
  await page.waitForURL(/\/policies\?label=/)
  expect(await page.getByRole('dialog').count() === 0, 'edit dialog opened as well')
})

await check('double-clicking "Add to policies" adds one policy', {}, async (page) => {
  await go(page, '/assistant')
  await page.getByRole('textbox', { name: 'Describe the policy you need' }).fill('A process for reviewing security incidents')
  await page.getByRole('button', { name: 'Generate policy draft' }).click()
  await page.getByRole('button', { name: 'Add to policies' }).dblclick()
  await page.waitForTimeout(1500)
  const count = await page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.policies.v2')).length)
  expect(count === 3, `${count - 2} policies were created`)
})

await check('switching workspace keeps an unsaved name', {}, async (page) => {
  await go(page, '/workspace-management')
  await page.getByLabel('Workspace name').fill('Renamed')
  await page.getByRole('button', { name: /^Workspace menu/ }).click()
  await page.getByRole('menuitemradio', { name: 'Second team' }).click()
  await page.waitForTimeout(1500)
  expect(await page.getByLabel('Workspace name').inputValue() === 'Renamed', 'edit was thrown away')
})

await check('Escape returns focus to the workspace menu button', {}, async (page) => {
  await go(page, '')
  const trigger = page.getByRole('button', { name: /^Workspace menu/ })
  await trigger.press('Enter')
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  expect(await trigger.evaluate((el) => el === document.activeElement), 'focus was lost')
})

await check('no console errors or warnings', {}, async () => {
  expect(!consoleProblems.size, [...consoleProblems].join(' | '))
})

await browser.close()
console.log(failures.length ? `FAIL ui-regressions (${failures.length} failing)` : 'PASS ui-regressions')
process.exitCode = failures.length ? 1 : 0
