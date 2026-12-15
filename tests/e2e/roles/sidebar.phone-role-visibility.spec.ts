import { expect, test } from '../support/fixtures'
import { navLink, workspaceMenuButton } from '../support/sidebar'

/** On a phone the shell is a drawer and the workspace menu is a sheet; the same rules apply there. */
test.describe('the phone drawer and sheets by role', () => {
  const openDrawer = async (page: import('@playwright/test').Page) => {
    await page.getByRole('button', { name: 'Toggle sidebar' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
  }

  test('a reviewer’s drawer has no Members, Settings, Draft with AI or New policy @mobile @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}`)
    await openDrawer(page)

    for (const name of ['Members', 'Settings', 'Draft with AI']) await expect(navLink(page, name)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New policy' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Search' })).toBeVisible()
    await expect(navLink(page, 'Policies')).toBeVisible()
  })

  test('a security admin’s drawer keeps the writing destinations and drops the owner’s @mobile @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    await page.goto(`/${team.workspaceId}`)
    await openDrawer(page)

    await expect(navLink(page, 'Members')).toHaveCount(0)
    await expect(navLink(page, 'Settings')).toHaveCount(0)
    await expect(navLink(page, 'Draft with AI')).toBeVisible()
    await expect(page.getByRole('button', { name: 'New policy' })).toBeVisible()
  })

  test('the owner’s drawer has everything @mobile', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}`)
    await openDrawer(page)

    await expect(navLink(page, 'Draft with AI')).toBeVisible()
    for (const name of ['Members', 'Settings']) await expect(navLink(page, name)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New policy' })).toBeVisible()
  })

  test('the workspace sheet offers owner entries only to the owner @mobile @regression', async ({ team }) => {
    for (const persona of ['security_admin', 'reviewer'] as const) {
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}`)
      await page.getByRole('button', { name: 'Toggle sidebar' }).click()
      await workspaceMenuButton(page).click()
      const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
      await expect(sheet).toBeVisible()
      await expect(sheet.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
      await expect(sheet.getByRole('button', { name: 'Invite people' })).toHaveCount(0)
      await expect(sheet.getByText('All workspaces')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
    }

    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}`)
    await page.getByRole('button', { name: 'Toggle sidebar' }).click()
    await workspaceMenuButton(page).click()
    const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
    await expect(sheet.getByRole('link', { name: 'Settings', exact: true })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Invite people' })).toBeVisible()
  })
})
