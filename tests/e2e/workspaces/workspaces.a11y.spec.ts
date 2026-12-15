import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces, workspaceTable } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

// The repository has no axe helper, so this checks the same ground by hand: one h1, a named
// table with column headers, named row controls, real times, and a visible focus ring.
for (const theme of ['light', 'dark'] as const) {
  test(`the list is a labelled table with named controls in ${theme} @a11y`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedMockWorkspaces(page, [
      { name: 'Payments team', role: 'owner', members: 12, policies: 3, activityDaysAgo: 1 },
      { name: 'Design Guild', role: 'reviewer', members: 2, policies: 1, activityDaysAgo: 2 },
    ])
    await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
    await page.goto('/')

    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    const table = workspaceTable(page)
    for (const name of ['Workspace', 'Your role', 'Members', 'Policies', 'Last activity']) await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible()
    await expect(table.locator('time[datetime]')).toHaveCount(2)
    await expect(table.locator('img[alt]:not([alt=""])')).toHaveCount(0)
    for (const name of ['Payments team', 'Design Guild']) {
      await expect(page.getByRole('button', { name: `More actions for ${name}` })).toBeVisible()
      await expect(page.getByRole('button', { name: `Open ${name}` })).toBeVisible()
    }

    await page.keyboard.press('Tab')
    await page.getByRole('button', { name: 'Payments team', exact: true }).focus()
    const outline = await page.getByRole('button', { name: 'Payments team', exact: true }).evaluate((element) => getComputedStyle(element).outlineStyle)
    expect(outline).not.toBe('none')
  })
}

test('the menu is keyboard operable and Escape returns focus to its button @a11y', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedMockWorkspaces(page, [{ name: 'Design Guild', role: 'reviewer' }])
  await page.goto('/')
  const more = page.getByRole('button', { name: 'More actions for Design Guild' })
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Open workspace' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()
})
