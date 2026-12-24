import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectMock, openPullFromList, openPullTab, setMockPatch } from '../support/mock-pull'

async function openRateLimit(page: Page, workspaceId: string, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
  await openPullFromList(page, workspaceId, 'payments-api', 'Add per-customer rate limiting')
  await openPullTab(page, 'Changes')
  await expect(page.getByRole('heading', { name: 'Changed files' })).toBeVisible()
}

/** The colour a token resolves to, as the browser reports a background. */
const tokenColour = (page: Page, token: string) => page.evaluate((name) => {
  const probe = document.createElement('div')
  probe.style.background = `var(${name})`
  document.body.append(probe)
  const value = getComputedStyle(probe).backgroundColor
  probe.remove()
  return value
}, token)

test.describe('Diff view', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('opens in Split on a wide screen, and the choice is remembered @regression', async ({ page, team }) => {
    await team.as('admin')
    await openRateLimit(page, team.workspaceId)
    const group = page.getByRole('radiogroup', { name: 'Diff view' })
    await expect(group.getByRole('radio', { name: 'Split' })).toBeChecked()
    await expect(page.getByRole('table', { name: 'Changes, side by side' }).first()).toBeVisible()

    await group.getByText('Unified').click()
    await expect(page.getByRole('table', { name: 'Changes, one column' }).first()).toBeVisible()
    await page.reload()
    await expect(page.getByRole('radiogroup', { name: 'Diff view' }).getByRole('radio', { name: 'Unified' })).toBeChecked()
    await expect(page.getByRole('table', { name: 'Changes, one column' }).first()).toBeVisible()
  })

  test('split puts removed lines on the left and added lines on the right @regression', async ({ page, team }) => {
    await team.as('admin')
    await openRateLimit(page, team.workspaceId)
    const row = page.getByRole('table', { name: 'Changes, side by side' }).first().locator('tr').filter({ has: page.locator('td:has-text("removed")') }).first()
    const cells = row.locator('td')
    await expect(cells.nth(1)).toContainText('removed')
    await expect(cells.nth(4)).toContainText('added')
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`added lines use the success colour, not colour alone (${theme}) @a11y @regression`, async ({ page, team }) => {
      await team.as('admin')
      await openRateLimit(page, team.workspaceId, theme)
      await page.getByRole('radiogroup', { name: 'Diff view' }).getByText('Unified').click()
      const added = page.getByRole('table', { name: 'Changes, one column' }).first().locator('tr').filter({ has: page.locator('td:text-is("addedadded"), td:has(.sr-only:text-is("added"))') }).first()
      await expect(added.locator('td').nth(2)).toContainText('added')
      await expect(added.locator('td').nth(2).locator('[aria-hidden="true"]')).toHaveText('+')
      const background = await added.evaluate((element) => getComputedStyle(element).backgroundColor)
      expect(background).toBe(await tokenColour(page, '--success-surface'))
      const removed = page.getByRole('table', { name: 'Changes, one column' }).first().locator('tr').filter({ has: page.locator('.sr-only:text-is("removed")') }).first()
      expect(await removed.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(await tokenColour(page, '--danger-surface'))
    })
  }

  for (const [lines, hidden] of [[400, 0], [401, 1]] as const) {
    test(`${lines} lines in four hunks ${hidden ? 'offer the one hidden line' : 'offer nothing more'} @regression`, async ({ page, team }) => {
      await team.as('admin')
      const hunk = (count: number, from: number) => `@@ -${from},${count} +${from},${count} @@\n${Array.from({ length: count }, (_, index) => ` line ${from + index}`).join('\n')}`
      const sizes = lines === 400 ? [100, 100, 100, 100] : [100, 100, 100, 101]
      const patch = `${sizes.map((count, index) => hunk(count, index * 1000 + 1)).join('\n')}\n`
      await connectMock(page, team.workspaceId)
      await setMockPatch(page, team.workspaceId, 209, 'src/routes/table.ts', patch)
      await openPullFromList(page, team.workspaceId, 'payments-api', 'Regenerate the API route table', { connected: true })
      await openPullTab(page, 'Changes')
      await expect(page.getByRole('table', { name: /Changes/ }).first()).toBeVisible()
      const more = page.getByRole('button', { name: /Show \d+ more lines/ })
      if (hidden) { await expect(more).toHaveText('Show 1 more lines (1 hidden)'); await more.click() }
      await expect(more).toHaveCount(0)
    })
  }

  test('a phone always gets Unified, without the switch @mobile @a11y', async ({ page, team }) => {
    await team.as('admin')
    await page.addInitScript(() => localStorage.setItem('zentra.diff-view', 'split'))
    await openRateLimit(page, team.workspaceId)
    await expect(page.getByRole('radiogroup', { name: 'Diff view' })).toHaveCount(0)
    await expect(page.getByRole('table', { name: 'Changes, one column' }).first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
