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
  test('Account settings opens the default workspace’s account page @smoke @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const id = await openAllWorkspaces(page)
    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Account settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${id}/settings$`))
    await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
  })

  test('App settings opens the default workspace’s app settings @smoke @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const id = await openAllWorkspaces(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'App settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${id}/app-settings$`))
    await expect(page.getByRole('heading', { level: 1, name: 'App settings', exact: true })).toBeVisible()
  })

  test('both work from the phone header @mobile', async ({ page }) => {
    const id = await openAllWorkspaces(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'App settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${id}/app-settings$`))

    await page.goto('/')
    await profileMenuButton(page).click()
    await page.getByRole('dialog', { name: 'Account menu' }).getByRole('link', { name: 'Account settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${id}/settings$`))
  })
})
