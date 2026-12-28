import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces, workspaceRow, workspaceTable } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

const MIXED = [
  { name: 'Payments team', role: 'owner' as const, members: 12, policies: 3, activityDaysAgo: 0.1, isDefault: true },
  { name: 'Design Guild', role: 'reviewer' as const, members: 4, policies: 1, activityDaysAgo: 3 },
  { name: 'Legacy audits', role: 'security_admin' as const, members: 6, policies: 8, activityDaysAgo: 5 },
]

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }) })

test('the grid groups owned workspaces before shared ones and says who owns what @regression', async ({ page }) => {
  await seedMockWorkspaces(page, MIXED, { view: 'grid' })
  await page.goto('/')
  const owned = page.getByRole('heading', { level: 2, name: /^Owned by you/ })
  const shared = page.getByRole('heading', { level: 2, name: /^Shared with you/ })
  await expect(owned).toBeVisible()
  await expect(shared).toBeVisible()
  expect((await owned.boundingBox())!.y).toBeLessThan((await shared.boundingBox())!.y)
  const ownedList = page.getByRole('list', { name: /^Owned by you/ })
  const sharedList = page.getByRole('list', { name: /^Shared with you/ })
  await expect(ownedList.getByRole('listitem')).toHaveCount(1)
  await expect(ownedList.getByText('Owner', { exact: true })).toBeVisible()
  await expect(sharedList.getByText('Shared · Reviewer', { exact: true })).toBeVisible()
  await expect(sharedList.getByText('Shared · Security admin', { exact: true })).toBeVisible()
  await expect(ownedList.getByRole('heading', { level: 3, name: 'Payments team' })).toBeVisible()
})

test('the list view has one row-group header per group and Owner in the role column @regression', async ({ page }) => {
  await seedMockWorkspaces(page, MIXED)
  await page.goto('/')
  const table = workspaceTable(page)
  await expect(table.locator('th[scope="rowgroup"]')).toHaveText([/^Owned by you\s*1$/, /^Shared with you\s*2$/])
  await expect(workspaceRow(page, 'Payments team').getByRole('cell').nth(1)).toHaveText('Owner')
  await expect(workspaceRow(page, 'Design Guild').getByRole('cell').nth(1)).toHaveText('Reviewer')
})

test('without both groups there are no headings, and filtered views are flat @regression', async ({ page }) => {
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner', activityDaysAgo: 1 }, { name: 'Billing', role: 'owner', activityDaysAgo: 2 }], { view: 'grid' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /^(Owned by you|Shared with you)/ })).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'Your workspaces' }).getByText('Owner', { exact: true })).toHaveCount(2)
})

test('the Owned by me filter shows a flat list @regression', async ({ page }) => {
  await seedMockWorkspaces(page, MIXED, { view: 'grid' })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 2, name: /^Owned by you/ })).toBeVisible()
  await page.getByRole('button', { name: 'Owned by me' }).click()
  await expect(page.getByRole('heading', { name: /^(Owned by you|Shared with you)/ })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Payments team' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Design Guild' })).toHaveCount(0)
})

test('empty views say what is missing and offer one action @regression', async ({ page }) => {
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }], { view: 'grid' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Shared with me' }).click()
  await expect(page.getByText('No one has shared a workspace with you yet.')).toBeVisible()
  await expect(page.getByText('Ask a workspace owner for a join code.')).toBeVisible()
  await page.getByRole('button', { name: 'Join with code' }).click()
  await expect(page.getByRole('dialog', { name: 'Join a workspace' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('searchbox', { name: 'Search workspaces' }).fill('zzz')
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await expect(page.getByText('No workspaces match “zzz”.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(page.getByRole('heading', { name: 'Payments team' })).toBeVisible()
})

for (const theme of ['light', 'dark'] as const) {
  test(`the grouped grid and table keep a clean heading and table structure in ${theme} @a11y`, async ({ page }) => {
    await seedMockWorkspaces(page, MIXED, { view: 'grid' })
    await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 2 })).toHaveCount(2)
    await expect(page.getByRole('region', { name: /^Owned by you/ })).toBeVisible()
    await expect(page.getByRole('region', { name: /^Shared with you/ })).toBeVisible()
    await page.getByRole('button', { name: 'List view' }).click()
    const table = workspaceTable(page)
    await expect(table.getByRole('rowgroup')).toHaveCount(3) // thead + one tbody per group
    await expect(table.locator('th[scope="rowgroup"]').first()).toHaveText(/^Owned by you/)
    // The Owner word keeps primary ink and a heavier weight, not a colour alone.
    const weight = await workspaceRow(page, 'Payments team').getByRole('cell').nth(1).evaluate((cell) => Number(getComputedStyle(cell).fontWeight))
    expect(weight).toBeGreaterThanOrEqual(600)
  })
}
