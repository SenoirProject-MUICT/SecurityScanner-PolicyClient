import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { arrive, bell, panel, seedNotifications, storedRows } from '../support/notifications'

test.skip(({ mode }) => mode !== 'mock', 'Arrival is simulated through the mock client; the backend has its own tests.')

const seed = [{ title: 'Pull request #142 needs review', minutesAgo: 4 }, { title: 'GitHub sync failed for acme/web', minutesAgo: 60 }, { title: 'Nok joined the workspace', minutesAgo: 180 }]

test.describe('a notification arriving while the list is open', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.install()
    await seedNotifications(page, seed)
    await openMockWorkspace(page)
    await expect(bell(page)).toHaveAccessibleName('Notifications, 3 unread')
    // Let the count cache age before the first fetch of the feed.
    await page.clock.fastForward(20_000)
    await bell(page).click()
    await expect(panel(page).getByRole('link', { name: /needs review/ })).toBeVisible()
    // Measure only once the popover has finished opening, or its own animation looks like movement.
    await panel(page).evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)))
  })

  test('does not move the rows; a pill offers the new item @regression', async ({ page }) => {
    const first = panel(page).getByRole('link', { name: /needs review/ })
    const before = await first.boundingBox()
    await arrive(page, { title: 'Pull request #144 needs review', minutesAgo: 0 })
    await page.clock.fastForward(60_000)

    await expect(bell(page)).toHaveAccessibleName('Notifications, 4 unread')
    await expect(panel(page).getByRole('button', { name: '1 new notification' })).toBeVisible()
    expect(await first.boundingBox()).toEqual(before)
    await expect(panel(page).getByRole('link', { name: /#144/ })).toHaveCount(0)

    await panel(page).getByRole('button', { name: '1 new notification' }).click()
    await expect(panel(page).getByRole('link').first()).toContainText('#144')
    await expect(panel(page).getByRole('button', { name: '1 new notification' })).toBeHidden()
  })

  test('Mark all read leaves the item behind the pill unread @regression', async ({ page }) => {
    await arrive(page, { id: 'late', title: 'Pull request #144 needs review', minutesAgo: 0 })
    await page.clock.fastForward(60_000)
    await expect(panel(page).getByRole('button', { name: '1 new notification' })).toBeVisible()

    await panel(page).getByRole('button', { name: 'Mark all read' }).click()

    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread')
    const rows = await storedRows(page)
    expect(rows.find((row) => row.id === 'late')?.readAt).toBeNull()
    expect(rows.filter((row) => row.readAt)).toHaveLength(3)
  })

  test('reopening shows an item counted while the panel was closed @regression', async ({ page }) => {
    await page.keyboard.press('Escape')
    await expect(panel(page)).toBeHidden()

    // The installed clock also runs with real time, so how old the count is by now depends on the
    // machine. Pause it, and read the count at a known moment: an arrival shows that it was read.
    // While paused, the app renders and animates only when the clock is run.
    await page.clock.pauseAt(Date.now() + 60_000)
    const returnToTab = async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
      await page.clock.runFor(1_000)
    }
    await arrive(page, { title: 'Pull request #143 needs review', minutesAgo: 1 })
    await page.clock.fastForward(31_000)
    await returnToTab()
    await expect(bell(page)).toHaveAccessibleName('Notifications, 4 unread')

    await page.clock.fastForward(20_000)
    await bell(page).click()
    await page.clock.runFor(1_000)
    await expect(panel(page).getByRole('link').first()).toContainText('#143')
    await page.keyboard.press('Escape')
    await page.clock.runFor(1_000)
    await expect(panel(page)).toBeHidden()
    await arrive(page, { title: 'Pull request #144 needs review', minutesAgo: 0 })

    // The count is stale at 37 s, but the feed was fetched only 17 s ago.
    await page.clock.fastForward(15_000)
    await returnToTab()
    await expect(bell(page)).toHaveAccessibleName('Notifications, 5 unread')

    await bell(page).click()
    await page.clock.runFor(1_000)
    await expect(panel(page).getByRole('link').first()).toContainText('#144')
    await expect(panel(page).getByRole('button', { name: /new notification/ })).toBeHidden()
  })

  test('closing and reopening shows the new item with no pill @regression', async ({ page }) => {
    await arrive(page, { title: 'Pull request #144 needs review', minutesAgo: 0 })
    await page.clock.fastForward(60_000)
    await expect(panel(page).getByRole('button', { name: '1 new notification' })).toBeVisible()
    await page.keyboard.press('Escape')
    await bell(page).click()
    await expect(panel(page).getByRole('link').first()).toContainText('#144')
    await expect(panel(page).getByRole('button', { name: /new notification/ })).toBeHidden()
  })
})
