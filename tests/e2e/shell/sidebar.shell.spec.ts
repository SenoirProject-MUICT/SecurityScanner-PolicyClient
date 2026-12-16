import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'
import { brandLink, navLink, profileMenuButton, quickSettingsButton, quickSettingsMenu, sidebarNav, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

const gapPx = (rows: Locator) => rows.evaluate((element) => getComputedStyle(element).rowGap)

test.describe('Sidebar structure', () => {
  test('puts the product mark at the very top, above the workspace and the destinations @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    const brand = brandLink(page)
    await expect(brand).toBeVisible()

    const brandBox = (await brand.boundingBox())!
    const workspaceBox = (await workspaceMenuButton(page).boundingBox())!
    const navBox = (await sidebarNav(page).boundingBox())!
    const profileBox = (await profileMenuButton(page).boundingBox())!

    expect(brandBox.y).toBeLessThan(workspaceBox.y)
    expect(workspaceBox.y).toBeLessThan(navBox.y)
    expect(navBox.y).toBeLessThan(profileBox.y)
  })

  test('keeps the design gutter around every sidebar block @regression', async ({ page }) => {
    await openMockWorkspace(page)
    // The page's enter animation briefly scales the shell; measure the resting layout.
    await settleLayout(page)
    const inner = await page.locator('[data-slot="sidebar"] [data-slot="sidebar-inner"]').boundingBox()
    expect(Math.round(inner!.width)).toBe(240)

    const gap = (selector: string, edge: 'left' | 'right' = 'left') => page.locator(selector).first().evaluate((element, edge) => {
      const box = element.getBoundingClientRect()
      const root = document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-inner"]')!.getBoundingClientRect()
      return Math.round(edge === 'left' ? box.left - root.left : root.right - box.right)
    }, edge)

    // The brand and group labels add their own 8px inside the sidebar's 8px gutter.
    expect(await gap('.shell-brand')).toBe(8)
    expect(await gap('.shell-brand-link')).toBe(16)
    expect(await gap('.shell-workspace-trigger')).toBe(8)
    expect(await gap('.shell-search')).toBe(8)
    expect(await gap('.shell-tool-button', 'right')).toBe(8)
    expect(await gap('[data-slot="sidebar-menu-button"]')).toBe(8)
    expect(await gap('[data-slot="sidebar-group-label"]')).toBe(8)
    expect(await gap('.shell-profile-trigger')).toBe(8)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`styles Search as a 1px accessible control at the design sizes, ${theme} @regression`, async ({ page }) => {
      await openMockWorkspace(page, { theme })
      await settleLayout(page)
      const style = await page.locator('.shell-search').evaluate((element) => {
        const box = getComputedStyle(element)
        const kbd = getComputedStyle(element.querySelector('kbd')!)
        return {
          borderWidth: box.borderTopWidth,
          borderColor: box.borderTopColor,
          radius: box.borderRadius,
          height: Math.round(element.getBoundingClientRect().height),
          kbdSize: kbd.fontSize,
          kbdWeight: kbd.fontWeight,
          kbdHeight: Math.round(element.querySelector('kbd')!.getBoundingClientRect().height),
        }
      })
      expect(style).toEqual({
        borderWidth: '1px',
        // The design's --border-default is below 3:1 on the canvas; this is the lightest passing tone.
        borderColor: theme === 'light' ? 'rgb(116, 131, 122)' : 'rgb(112, 112, 112)',
        radius: '8px',
        height: 32,
        kbdSize: '11px',
        kbdWeight: '500',
        kbdHeight: 18,
      })
    })
  }

  test('keeps 4px between destination rows @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(navLink(page, 'Overview')).toBeVisible()
    expect(await gapPx(sidebarNav(page).locator('[data-slot="sidebar-menu"]').first())).toBe('4px')

    const first = (await navLink(page, 'Policies').boundingBox())!
    const second = (await navLink(page, 'Labels').boundingBox())!
    expect(Math.round(second.y - (first.y + first.height))).toBe(4)
  })
})

test.describe('Profile menu', () => {
  test('opens from the footer by click and lists the personal destinations @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await profileMenuButton(page).click()
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    for (const name of ['Account settings', 'Sign out']) await expect(menu.getByRole('menuitem', { name })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'App settings' })).toHaveCount(0)
  })

  test('opens by keyboard and returns focus on Escape @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await profileMenuButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeFocused()

    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(profileMenuButton(page)).toBeFocused()
  })

  test('opens App settings at the workspace route @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'App settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/app-settings$`))
    await expect(page.getByRole('heading', { level: 1, name: 'App settings' })).toBeVisible()
  })

  test('still offers Account settings at its existing route @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Account settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/settings$`))
  })
})

test.describe('Workspace menu', () => {
  test('opens the workspace actions and starts an invitation @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await workspaceMenuButton(page).click()
    const menu = page.getByRole('menu')
    await expect(menu.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Invite people' }).click()
    const dialog = page.getByRole('dialog', { name: 'Invite a member' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Email address')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(workspaceMenuButton(page)).toBeFocused()
  })

  test('sends Settings to the workspace settings route @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await workspaceMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=general$`))
  })
})
