import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { statusBar } from '../support/policy-detail'

// The repository has no axe helper in tests/e2e/support, so this checks the same ground by hand:
// heading order, landmarks, names, time elements and focus.
test.describe('policy detail accessibility', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const theme of ['light', 'dark'] as const) {
    test(`has one h1, ordered h2 sections, labelled landmarks and dates as time in ${theme} @a11y`, async ({ team, page }) => {
      await team.setReview(false)
      const id = await team.createPolicy('admin', 'Accessible', 'publish')
      await team.as('admin')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await openPolicy(page, team, id)
      await expect(page.getByRole('heading', { level: 1, name: 'Accessible' })).toHaveCount(1)
      const sections = (await page.getByRole('heading', { level: 2 }).allTextContents()).map((text) => text.replace(/\d+ events?$/, '')).filter((text) => ['Policy', 'Details', 'Labels', 'Shares a label with', 'History'].includes(text))
      expect(sections).toEqual(['Policy', 'Details', 'Labels', 'Shares a label with', 'History'])
      await expect(page.getByRole('complementary', { name: 'Policy details' })).toBeVisible()
      await expect(page.getByRole('switch', { name: 'Applies to AI checks' })).toHaveAccessibleDescription(/approved version|Version 1|published version/)
      await expect(page.getByRole('button', { name: 'More actions' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'What does When it applies mean?' })).toBeVisible()
      expect(await page.locator('.policy-page time').count()).toBeGreaterThan(2)
      expect(await page.locator('.policy-page time:not([datetime])').count()).toBe(0)
      const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
      expect(dark).toBe(theme === 'dark')
    })
  }

  test('controls show a visible focus ring from the keyboard @a11y', async ({ team, page }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Focus', 'publish')
    await team.as('admin')
    await openPolicy(page, team, id)
    for (const control of [page.getByRole('button', { name: 'Edit', exact: true }), page.getByRole('button', { name: 'More actions' }), statusBar(page).getByRole('switch'), page.getByRole('button', { name: 'What does When it applies mean?' })]) {
      await control.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(control).toBeFocused()
      expect(await control.evaluate((element) => { const style = getComputedStyle(element); return style.outlineStyle !== 'none' || style.boxShadow !== 'none' })).toBe(true)
    }
  })

  test('after Approve, focus lands on the status bar @a11y', async ({ team, page }) => {
    await team.setReview(true)
    const id = await team.createPolicy('security_admin', 'Approve me', 'publish')
    await team.as('admin')
    await openPolicy(page, team, id)
    await statusBar(page).getByRole('button', { name: 'Approve…' }).click()
    await page.getByRole('dialog', { name: 'Approve this policy' }).getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Applies to AI checks' })).toBeVisible()
    await expect(statusBar(page)).toBeFocused()
  })
})
