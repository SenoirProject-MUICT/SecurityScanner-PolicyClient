import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { article, openElements } from '../support/help-article'

// Only the mock web server is built with the test pages (HELP_TEST_PAGES_DIR); the real stack serves docs/help only.
test.skip(({ mode }) => mode !== 'mock', 'The test pages exist only in the mock build.')

// Copy gives what the reader needs to paste: this server's address, and no explanations.

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
const selection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? '')

test('copies this server’s real address, from the address line and from code', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openElements(page)
  const body = article(page)
  await expect(body).not.toContainText('policy.example.com')

  await body.getByRole('button', { name: 'Copy the address' }).click()
  await expect(body.getByRole('button', { name: 'Copied' })).toBeVisible()
  const address = await clipboard(page)
  expect(address).toMatch(/^https?:\/\/[^/]+\/api\/v1\/scanner\/policies$/)

  await body.getByRole('button', { name: 'Copy the Shell code' }).click()
  await expect.poll(() => clipboard(page)).toBe(
    `curl -sS --fail-with-body \\\n  -H "Authorization: Bearer $POLICYDESK_API_KEY" \\\n  "${address}"`)
})

test('copying an explained answer leaves the explanations out', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openElements(page)
  const answer = article(page).getByRole('list').filter({ hasText: 'The workspace your key belongs to.' })
  await answer.selectText()
  // The clipboard, not the selection: this is what the reader pastes.
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => clipboard(page)).toContain('"policies"')
  const copied = await clipboard(page)
  expect(copied).not.toContain('The workspace your key belongs to.')
  expect(JSON.parse(copied)).toMatchObject({ count: 1, policies: [] })
})

test('the Copy button on an explained answer gives the same pure JSON', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openElements(page)

  await article(page).getByRole('button', { name: 'Copy the example answer' }).click()

  await expect.poll(() => clipboard(page)).toBe(
    '{\n  "workspaceId": "00000000-0000-0000-0000-000000000001",\n  "count": 1,\n  "policies": []\n}')
})

test('screen readers still read the explanations that copying leaves out', async ({ page }) => {
  await openElements(page)
  const answer = article(page).getByRole('list').filter({ hasText: 'The workspace your key belongs to.' })
  const spoken = await answer.ariaSnapshot()
  for (const explanation of ['The workspace your key belongs to.', 'How many policies are below.', 'Never drafts, pending or rejected.']) {
    expect(spoken).toContain(explanation)
  }
})

test('a browser that refuses to copy gets the text selected instead', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')) } })
  })
  await openElements(page)
  const body = article(page)

  await body.getByRole('button', { name: 'Copy .github/workflows/skillscan.yml' }).click()

  await expect(body.getByRole('status').filter({ hasText: 'Your browser blocked copying' })).toBeVisible()
  expect(await selection(page)).toContain('name: skillscan')
  expect(await selection(page)).toContain('  pull_request:')
})
