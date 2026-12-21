import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces } from '../support/mock-workspaces'
import { profileMenuButton, quickSettingsButton, quickSettingsMenu } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

// Outside a workspace the two destinations open the user's selected workspace (the default one here).
async function openAllWorkspaces(page: import('@playwright/test').Page) {
  const ids = await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner', isDefault: true }, { name: 'Design Guild', role: 'reviewer' }])
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible()
  return ids['Payments team']
}

test.describe('All workspaces: personal destinations', () => {
  test('Account opens the Settings overlay on All workspaces @smoke @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openAllWorkspaces(page)
    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Account', exact: true }).click()
    await expect(page).toHaveURL(/\/\?settings=account$/)
    await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
  })

  test('Settings opens the overlay from the gear on All workspaces @smoke @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openAllWorkspaces(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/\?settings=account$/)
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  })

  test('both work from the phone header @mobile', async ({ page }) => {
    await openAllWorkspaces(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/\?settings=/)
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
    await page.goto('/')
    await profileMenuButton(page).click()
    await page.getByRole('dialog', { name: 'Account menu' }).getByRole('button', { name: 'Account', exact: true }).click()
    await expect(page).toHaveURL(/\/\?settings=account$/)
  })
})
