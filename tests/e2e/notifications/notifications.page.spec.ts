import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { arrive, bell, panel, seedNotifications, storedRows } from '../support/notifications'

test.skip(({ mode }) => mode !== 'mock', 'The page is exercised through the mock client; the backend has its own tests.')

const many = Array.from({ length: 35 }, (_, index) => ({ title: `Item ${String(index + 1).padStart(2, '0')}`, minutesAgo: index + 1, read: index % 2 === 1 }))
const mixed = [
  { title: 'Workspace one', minutesAgo: 5 },
  { title: 'Zentra update', minutesAgo: 10, category: 'app' as const, workspace: null, link: '/app-settings' },
  { title: 'Password changed', minutesAgo: 20, category: 'account' as const, workspace: null, link: '/settings', read: true },
]

test.describe('notifications page', () => {
  test('filters live in the URL and narrow the list @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, mixed)
    await openMockWorkspace(page, { path: '/notifications' })
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
    await expect(page.locator('.ntf-row')).toHaveCount(3)

    await page.getByRole('button', { name: /^Unread/ }).click()
    await expect(page).toHaveURL(/show=unread/)
    await expect(page.locator('.ntf-row')).toHaveCount(2)

    await page.getByLabel('Category').selectOption('app')
    await expect(page).toHaveURL(/category=app/)
    await expect(page.locator('.ntf-row')).toHaveCount(1)
    await expect(page.getByText('Zentra update')).toBeVisible()
  })

  test('changing a filter shows the items of the new filter, never a "new notifications" pill @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, mixed)
    // The account item is the oldest; everything else is newer than it.
    await openMockWorkspace(page, { path: '/notifications?category=account' })
    await expect(page.locator('.ntf-row')).toHaveCount(1)

    await page.getByLabel('Category').selectOption('')
    await expect(page.locator('.ntf-row')).toHaveCount(3)
    await expect(page.getByRole('button', { name: /new notification/ })).toHaveCount(0)

    await page.getByRole('button', { name: /^Unread/ }).click()
    await page.getByRole('button', { name: /^All$/ }).click()
    await expect(page.locator('.ntf-row')).toHaveCount(3)
    await expect(page.getByRole('button', { name: /new notification/ })).toHaveCount(0)
  })

  test('after broadening a filter, Mark all read covers everything shown and a genuine arrival still waits behind the pill @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, [...mixed.slice(0, 2), { ...mixed[2], read: false }])
    await openMockWorkspace(page, { path: '/notifications?category=account' })
    await expect(page.locator('.ntf-row')).toHaveCount(1)

    await page.getByLabel('Category').selectOption('')
    await expect(page.locator('.ntf-row')).toHaveCount(3)
    await expect(page.getByRole('button', { name: /new notification/ })).toHaveCount(0)

    // The cutoff is the newest item of the broadened list, so all three are marked.
    await arrive(page, { id: 'late', title: 'Arrived later', minutesAgo: 0 })
    await page.getByRole('button', { name: 'Mark all read' }).click()
    await expect(page.getByText('Marked 3 as read')).toBeVisible()
    const rows = await storedRows(page)
    expect(rows.filter((row) => row.readAt)).toHaveLength(3)
    expect(rows.find((row) => row.id === 'late')?.readAt).toBeNull()
  })

  test('a genuine arrival after a filter change appears behind the pill, not in the list @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.install()
    await seedNotifications(page, mixed)
    await openMockWorkspace(page, { path: '/notifications?category=account' })
    await page.getByLabel('Category').selectOption('')
    await expect(page.locator('.ntf-row')).toHaveCount(3)

    await arrive(page, { id: 'late', title: 'Arrived later', minutesAgo: 0 })
    await page.clock.fastForward(60_000)
    await expect(page.getByRole('button', { name: '1 new notification' })).toBeVisible()
    await expect(page.locator('.ntf-row')).toHaveCount(3)
    await page.getByRole('button', { name: '1 new notification' }).click()
    await expect(page.locator('.ntf-row')).toHaveCount(4)
  })

  test('an end-date reminder shows the date first, the author note, and opens the policy @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const workspace = { id: 'ws-acme', name: 'Northwind Security' }
    await seedNotifications(page, [
      {
        type: 'workspace.policy_ending_soon',
        title: 'Policy ends 10 Jan 2027: “Access reviews every quarter”',
        body: 'You wrote this policy. Edit it to choose a new end date, or let it end.',
        link: '/policies/policy-1',
        workspace,
        data: { policy_id: 'policy-1', policy: 'Access reviews every quarter', end_date: '10 Jan 2027', effective_until: '2027-01-10', days_before: 14 },
      },
      {
        type: 'workspace.policy_ending_soon',
        title: 'Policy ends 28 Dec 2026: “Contractor access to staging”',
        body: 'Edit it to choose a new end date, or let it end.',
        link: '/policies/policy-2',
        minutesAgo: 10,
        workspace,
        data: { policy_id: 'policy-2', policy: 'Contractor access to staging', end_date: '28 Dec 2026', effective_until: '2026-12-28', days_before: 1 },
      },
    ])
    const { workspaceId } = await openMockWorkspace(page, { path: '/notifications' })
    const author = page.locator('.ntf-row').filter({ hasText: 'Policy ends 10 Jan 2027' })
    await expect(author).toContainText('Policy ends 10 Jan 2027: “Access reviews every quarter”')
    await expect(author).toContainText('You wrote this policy. Edit it to choose a new end date, or let it end.')
    const admin = page.locator('.ntf-row').filter({ hasText: 'Policy ends 28 Dec 2026' })
    await expect(admin).toContainText('Edit it to choose a new end date, or let it end.')
    await expect(admin).not.toContainText('You wrote this policy.')
    await author.getByRole('link').click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies/policy-1$`))
    await expect(page.getByRole('heading', { name: 'Policy not found' })).toBeVisible()
  })

  test('an empty filter offers Show all, which clears the filters @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, [{ title: 'Only read', read: true }])
    await openMockWorkspace(page, { path: '/notifications?show=unread' })
    await expect(page.getByText('No unread notifications')).toBeVisible()
    await page.getByRole('button', { name: 'Show all' }).click()
    await expect(page).not.toHaveURL(/show=unread/)
    await expect(page.locator('.ntf-row')).toHaveCount(1)
  })

  test('Load older appends the next page, then the retention sentence replaces the button @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, many)
    await openMockWorkspace(page, { path: '/notifications' })
    await expect(page.locator('.ntf-row')).toHaveCount(30)
    await page.getByRole('button', { name: 'Load older' }).click()
    await expect(page.locator('.ntf-row')).toHaveCount(35)
    await expect(page.getByRole('button', { name: 'Load older' })).toBeHidden()
    await expect(page.getByText('Notifications are kept for 90 days.')).toBeVisible()
  })

  test('Select, tick two and Mark as read changes just those two @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, [{ title: 'A' }, { title: 'B' }, { title: 'C' }])
    await openMockWorkspace(page, { path: '/notifications' })
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Select: A' }).check()
    await page.getByRole('checkbox', { name: 'Select: B' }).check()
    await expect(page.getByText('2 selected')).toBeVisible()
    await page.getByRole('button', { name: 'Mark as read' }).click()
    const rows = await storedRows(page)
    expect(rows.filter((row) => row.readAt).map((row) => row.id).sort()).toEqual(['n1', 'n2'])
    await expect(page.getByRole('button', { name: 'Select', exact: true })).toBeVisible()
  })

  test('Mark all read on the page says what changed @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedNotifications(page, mixed)
    await openMockWorkspace(page, { path: '/notifications' })
    await page.getByRole('button', { name: 'Mark all read' }).click()
    await expect(page.getByText('Marked 2 as read')).toBeVisible()
    await expect(bell(page)).toHaveAccessibleName('Notifications')
  })

  test('on a phone the bell is in the top bar, not the drawer; the sheet has big rows @mobile @a11y', async ({ page }) => {
    await seedNotifications(page, mixed)
    await openMockWorkspace(page)
    await expect(bell(page)).toBeVisible()
    await page.getByRole('button', { name: 'Toggle sidebar' }).click()
    await expect(page.getByRole('button', { name: 'Quick settings' })).toBeVisible()
    await expect(page.locator('.shell-footer-tools').getByRole('button', { name: /^Notifications/ })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await bell(page).click()
    await expect(panel(page)).toBeVisible()
    for (const link of await panel(page).locator('.ntf-link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    const more = panel(page).getByRole('button', { name: /^More actions for: / }).first()
    await expect(more).toBeVisible()
    expect((await more.boundingBox())!.width).toBeGreaterThanOrEqual(44)
  })
})
