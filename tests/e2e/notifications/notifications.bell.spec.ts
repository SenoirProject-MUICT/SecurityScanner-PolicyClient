import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { bell, panel, seedNotifications } from '../support/notifications'

test.skip(({ mode }) => mode !== 'mock', 'The bell is exercised through the mock client; the backend has its own tests.')

const unread = (count: number) => Array.from({ length: count }, (_, index) => ({ title: `Unread ${index + 1}` }))

test.describe('notification bell', () => {
  test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }) })

  test('with nothing unread it is named "Notifications" and shows no badge @smoke', async ({ page }) => {
    await seedNotifications(page, [{ title: 'Old', read: true }])
    await openMockWorkspace(page)
    await expect(bell(page)).toHaveAccessibleName('Notifications')
    await expect(bell(page).locator('.ntf-badge')).toHaveCount(0)
  })

  test('with unread items the name and badge carry the count @smoke @a11y', async ({ page }) => {
    await seedNotifications(page, unread(3))
    await openMockWorkspace(page)
    await expect(bell(page)).toHaveAccessibleName('Notifications, 3 unread')
    await expect(bell(page).locator('.ntf-badge')).toHaveText('3')
    await expect(bell(page).locator('.ntf-badge')).toHaveAttribute('aria-hidden', 'true')
  })

  test('twelve unread show 9+ but the name keeps the real number @regression', async ({ page }) => {
    await seedNotifications(page, unread(12))
    await openMockWorkspace(page)
    await expect(bell(page).locator('.ntf-badge')).toHaveText('9+')
    await expect(bell(page)).toHaveAccessibleName('Notifications, 12 unread')
  })

  test('the bell sits before the gear in the footer, and hovering shows a tooltip @regression', async ({ page }) => {
    await seedNotifications(page, unread(1))
    await openMockWorkspace(page)
    const footer = page.locator('.shell-footer-tools')
    await expect(footer.getByRole('button')).toHaveText([/9\+|\d/, ''])
    await expect(footer.getByRole('button').first()).toHaveAccessibleName(/^Notifications/)
    await expect(footer.getByRole('button').nth(1)).toHaveAccessibleName('Quick settings')
    await bell(page).hover()
    await expect(page.locator('.ui-tooltip').filter({ hasText: 'Notifications · 1 unread' })).toBeVisible()
  })

  test('the open panel is a named dialog whose heading takes focus @a11y', async ({ page }) => {
    await seedNotifications(page, unread(2))
    await openMockWorkspace(page)
    await bell(page).click()
    await expect(panel(page)).toBeVisible()
    await expect(panel(page).getByRole('heading', { level: 2, name: 'Notifications' })).toBeFocused()
    for (const name of ['Mark all read']) await expect(panel(page).getByRole('button', { name })).toBeVisible()
    await expect(panel(page).getByRole('link', { name: 'View all notifications' })).toBeVisible()
    // Every row is a link with an action button beside it, each with a name.
    await expect(panel(page).getByRole('button', { name: /^More actions for: / })).toHaveCount(2)
  })
})
