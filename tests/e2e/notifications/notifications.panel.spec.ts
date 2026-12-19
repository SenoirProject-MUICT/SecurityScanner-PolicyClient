import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { bell, panel, seedNotifications, storedRows } from '../support/notifications'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The panel is exercised through the mock client; the backend has its own tests.')

const items = [
  { title: 'Pull request #142 needs review', minutesAgo: 4 },
  { title: 'GitHub sync failed for acme/web', minutesAgo: 60 },
  { title: 'Zentra 2.4.0 is available', minutesAgo: 60 * 24, category: 'app' as const, workspace: null, link: '/?settings=admin-update' },
  { title: 'Your password was changed', minutesAgo: 60 * 24 * 5, category: 'account' as const, workspace: null, read: true, link: '/settings' },
]

test.describe('notification panel', () => {
  test.use({ timezoneId: 'UTC' })

  test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }) })

  test('lists newest first under day headings, and opening marks nothing read @regression', async ({ page }) => {
    const now = new Date('2026-12-17T05:00:00Z')
    await page.clock.setFixedTime(now)
    await seedNotifications(page, items, now.getTime())
    await openMockWorkspace(page)
    await bell(page).click()
    await expect(panel(page).getByRole('heading', { level: 3 })).toHaveText(['Today', 'Yesterday', 'Earlier'])
    await expect(panel(page).getByRole('link', { name: /needs review/ }).first()).toBeVisible()
    const titles = await panel(page).locator('.ntf-title').allInnerTexts()
    expect(titles[0]).toContain('Pull request #142 needs review')
    await expect(bell(page)).toHaveAccessibleName('Notifications, 3 unread')
    expect((await storedRows(page)).filter((row) => row.readAt).length).toBe(1)
  })

  test('clicking an update notification marks it read, closes the panel and opens Administration @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await seedNotifications(page, items)
    const { workspaceId } = await openMockWorkspace(page)
    await bell(page).click()
    await panel(page).getByRole('link', { name: /Zentra 2.4.0/ }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=admin-update$`))
    await expect(settingsDialog(page).getByRole('heading', { name: 'App update' })).toBeVisible()
    await expect(panel(page)).toBeHidden()
    await settingsDialog(page).getByRole('button', { name: 'Close settings' }).click()
    await expect(bell(page)).toHaveAccessibleName('Notifications, 2 unread')
    expect((await storedRows(page)).find((row) => row.id === 'n3')?.readAt).toBeTruthy()
  })

  test('a stored legacy update notification opens App update, not the removed page @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await seedNotifications(page, [{ ...items[2], type: 'app.update_available', link: '/app-settings?section=about' }])
    await openMockWorkspace(page)
    await bell(page).click()
    await panel(page).getByRole('link', { name: /Zentra 2.4.0/ }).click()
    await expect(page).toHaveURL(/\?settings=admin-update$/)
    await expect(settingsDialog(page).getByRole('heading', { name: 'App update' })).toBeVisible()
  })

  test('the menu marks an item unread again, and Mark all read clears every dot @regression', async ({ page }) => {
    await seedNotifications(page, items)
    await openMockWorkspace(page)
    await bell(page).click()
    await panel(page).getByRole('button', { name: /^More actions for: Your password/ }).click()
    await page.getByRole('menuitem', { name: 'Mark as unread' }).click()
    await expect(bell(page)).toHaveAccessibleName('Notifications, 4 unread')
    await panel(page).getByRole('button', { name: 'Mark all read' }).click()
    await expect(bell(page)).toHaveAccessibleName('Notifications')
    await expect(panel(page).locator('.ntf-row[data-unread]')).toHaveCount(0)
    expect((await storedRows(page)).every((row) => row.readAt)).toBe(true)
  })

  test('Escape closes the panel and focus returns to the bell @a11y', async ({ page }) => {
    await seedNotifications(page, items)
    await openMockWorkspace(page)
    await bell(page).click()
    await expect(panel(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel(page)).toBeHidden()
    await expect(bell(page)).toBeFocused()
  })

  test('shows plain empty, loading and error states with a way to recover @regression', async ({ page }) => {
    await seedNotifications(page, [])
    await openMockWorkspace(page)
    await bell(page).click()
    await expect(panel(page).getByText('No notifications yet')).toBeVisible()
    await expect(panel(page).getByText('Invitations, workspace changes and Zentra updates will show up here.')).toBeVisible()
    await expect(panel(page).getByRole('link', { name: 'View all notifications' })).toBeHidden()
  })

  test('a slow list shows a loading status, a failing one says so and Try again recovers @regression', async ({ page }) => {
    await seedNotifications(page, items)
    await openMockWorkspace(page)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:notifications', '1500'))
    await bell(page).click()
    await expect(panel(page).getByRole('status', { name: 'Loading notifications' })).toBeVisible()
    await expect(panel(page).getByRole('link', { name: /needs review/ })).toBeVisible()
    await page.keyboard.press('Escape')

    await page.evaluate(() => { sessionStorage.removeItem('mock-delay:notifications'); sessionStorage.setItem('mock-fail:notifications', '1') })
    await page.reload()
    await bell(page).click()
    await expect(panel(page).getByText("Couldn't load notifications")).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:notifications'))
    await panel(page).getByRole('button', { name: 'Try again' }).click()
    await expect(panel(page).getByRole('link', { name: /needs review/ })).toBeVisible()
  })
})
