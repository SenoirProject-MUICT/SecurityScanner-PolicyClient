import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink, profileMenuButton, quickSettingsButton, quickSettingsMenu, sidebarToggle, workspaceMenuButton } from '../support/sidebar'

// Tagged @mobile, so these run in the 360px projects.
test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test.describe('Phone drawer', () => {
  test('opens and closes from named 44px controls @mobile @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    const drawer = page.getByRole('dialog')
    await expect(drawer).toBeVisible()

    const close = page.getByRole('button', { name: 'Close menu' })
    const box = (await close.boundingBox())!
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44)
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44)

    await close.click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(sidebarToggle(page)).toBeFocused()
  })

  test('keeps the 8px drawer gutter around Search and New policy @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    const gaps = await page.evaluate(() => {
      const drawer = document.querySelector('[data-slot="sidebar"][data-mobile="true"]')!
      const root = drawer.getBoundingClientRect()
      const at = (selector: string) => drawer.querySelector(selector)!.getBoundingClientRect()
      return {
        padding: getComputedStyle(drawer).paddingLeft,
        searchLeft: Math.round(at('.shell-search').left - root.left),
        newPolicyRight: Math.round(root.right - at('.shell-tool-button').right),
        brandLeft: Math.round(at('.shell-brand').left - root.left),
      }
    })
    expect(gaps).toEqual({ padding: '8px', searchLeft: 8, newPolicyRight: 8, brandLeft: 8 })
  })

  test('keeps 44px rows, 4px apart, in the drawer @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    const overview = navLink(page, 'Overview')
    await expect(overview).toBeVisible()
    expect(Math.round((await overview.boundingBox())!.height)).toBe(44)
    expect(await page.locator('[data-slot="sidebar-menu"]').first().evaluate((element) => getComputedStyle(element).rowGap)).toBe('4px')
  })

  test('opens the workspace menu as a bottom sheet and invites from it @mobile @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await workspaceMenuButton(page).click()

    const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
    await expect(sheet).toBeVisible()
    const invite = sheet.getByRole('button', { name: 'Invite people' })
    await expect(invite).toBeVisible()
    expect(Math.round((await invite.boundingBox())!.height)).toBeGreaterThanOrEqual(44)

    const row = sheet.getByRole('button', { name: /E2E workspace/ })
    expect(Math.round((await row.boundingBox())!.height)).toBe(48)

    await invite.click()
    await expect(page.getByRole('dialog', { name: 'Invite a member' })).toBeVisible()
  })

  test('reaches Settings from Quick settings in the drawer @mobile @a11y', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=`))
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Account menu' })).toHaveCount(0)
  })
})
