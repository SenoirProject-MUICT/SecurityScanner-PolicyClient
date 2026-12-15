import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces, workspaceRow, workspaceTable } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

test.describe('All workspaces list', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedMockWorkspaces(page, [
      { name: 'Payments team', role: 'owner', members: 12, policies: 3, activityDaysAgo: 0.1, isDefault: true },
      { name: 'Design Guild', role: 'reviewer', members: 1, policies: 1, activityDaysAgo: 3 },
      { name: 'Legacy audits', role: 'security_admin', members: 4, policies: 0, activityDaysAgo: 40 },
    ])
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
  })

  test('shows role, member and policy counts and last activity for each workspace @regression', async ({ page }) => {
    await expect(page.getByText('You’re in 3 workspaces.')).toBeVisible()
    const payments = workspaceRow(page, 'Payments team')
    await expect(payments.getByRole('cell').nth(1)).toHaveText('Owner')
    await expect(payments.getByRole('cell').nth(2)).toHaveText('12')
    await expect(payments.getByRole('cell').nth(3)).toHaveText('3')
    await expect(payments.getByText('Default', { exact: true })).toBeVisible()
    await expect(payments.getByRole('cell').nth(4)).toContainText('hours ago')
    const guild = workspaceRow(page, 'Design Guild')
    await expect(guild.getByRole('cell').nth(1)).toHaveText('Reviewer')
    await expect(guild.getByRole('cell').nth(4)).toContainText('3 days ago')
    await expect(workspaceRow(page, 'Legacy audits').getByRole('cell').nth(1)).toHaveText('Security admin')
    await expect(workspaceRow(page, 'Legacy audits').getByRole('cell').nth(3)).toHaveText('0')
  })

  test('lists the most recently active workspace first @regression', async ({ page }) => {
    const names = await workspaceTable(page).locator('.wsl-name').allTextContents()
    expect(names).toEqual(['Payments team', 'Design Guild', 'Legacy audits'])
  })

  test('uses the whole width beside the sidebar at 1440 @regression', async ({ page }) => {
    const box = await workspaceTable(page).boundingBox()
    // Sidebar 264px; the list then runs to within the 48px page padding (plus the page transition) of the window edge.
    expect(box?.width ?? 0).toBeGreaterThan(1000)
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeGreaterThan(1440 - 96)
  })

  test('has no delete action; deleting lives in Workspace settings @regression', async ({ page }) => {
    await page.getByRole('button', { name: 'More actions for Payments team' }).click()
    await expect(page.getByRole('menuitem', { name: 'Open settings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /delete/i })).toHaveCount(0)
  })
})

test('searches, filters by ownership and sorts @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedMockWorkspaces(page, Array.from({ length: 8 }, (_, index) => ({ name: `Team ${String.fromCharCode(72 - index)}`, role: 'reviewer' as const, activityDaysAgo: index + 1 })))
  await page.goto('/')
  await expect(workspaceTable(page)).toBeVisible()
  const names = () => workspaceTable(page).locator('.wsl-name').allTextContents()
  expect((await names())[0]).toBe('Team H')
  await page.getByRole('button', { name: /^Sort:/ }).click()
  await page.getByRole('menuitemradio', { name: 'Name' }).click()
  expect((await names())[0]).toBe('Team A')
  await page.getByPlaceholder('Search workspaces').fill('team c')
  expect(await names()).toEqual(['Team C'])
  await page.getByPlaceholder('Search workspaces').fill('zzz')
  await expect(page.getByText('No workspaces match “zzz”.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  expect(await names()).toHaveLength(8)
})

test('a long name is cut to one line and keeps its full text in the title @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const long = `Payments team — PCI scope ${'and more '.repeat(14)}`.trim()
  await seedMockWorkspaces(page, [{ name: long, role: 'reviewer' }])
  await page.goto('/')
  await expect(workspaceTable(page)).toBeVisible()
  const name = workspaceTable(page).locator('.wsl-name')
  await expect(name).toHaveAttribute('title', long)
  expect((await name.boundingBox())?.height ?? 99).toBeLessThan(24)
})

test('shows workspaces as cards in the grid layout and remembers the layout @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedMockWorkspaces(page, [
    { name: 'Payments team', role: 'owner', members: 12, policies: 48, activityDaysAgo: 0.1 },
    { name: 'Design Guild', role: 'reviewer', members: 1, policies: 1, activityDaysAgo: 3 },
  ], { view: 'grid' })
  await page.goto('/')
  const grid = page.getByRole('list', { name: 'Your workspaces' })
  await expect(grid.getByRole('listitem')).toHaveCount(2)
  await expect(grid.getByRole('listitem').first()).toContainText('Owner')
  await expect(grid.getByRole('listitem').first()).toContainText('12 members')
  await expect(grid.getByRole('listitem').first()).toContainText('48 policies')
  await page.getByRole('button', { name: 'List view' }).click()
  await expect(workspaceTable(page)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('zentra-workspaces-view'))).toBe('list')
  await page.getByRole('button', { name: 'Grid view' }).click()
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Owned by me' }).click()
  await expect(grid.getByRole('listitem')).toHaveCount(1)
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible()
  await expect(page.locator('.workspace-manager-topbar')).toHaveCount(0)
})
