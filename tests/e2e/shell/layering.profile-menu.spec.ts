import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMockWorkspaces } from '../support/mock-workspaces'
import { profileMenuButton, quickSettingsButton, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

/** True when the element at the middle of the first menu item is inside the menu itself. */
const firstItemOnTop = (menu: Locator) => menu.evaluate((element) => {
  const item = element.querySelector('[role^="menuitem"]')!.getBoundingClientRect()
  const hit = document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2)
  return Boolean(hit && element.contains(hit))
})
const zIndexOf = (page: Page, selector: string) => page.evaluate((query) => getComputedStyle(document.querySelector(query)!).zIndex, selector)

test('the account menu on All workspaces opens above the search box and the page @smoke @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }])
  await page.goto('/')
  await profileMenuButton(page).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  expect(await firstItemOnTop(menu)).toBe(true)
  await expect(menu.getByRole('menuitem')).toHaveText([/Account settings/, /Sign out/])
})

test('Quick settings on All workspaces opens above the page too @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }])
  await page.goto('/')
  await quickSettingsButton(page).click()
  expect(await firstItemOnTop(page.getByRole('menu', { name: 'Quick settings' }))).toBe(true)
})

test('menus use the layering scale: popover 60 over the sidebar 20 @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openMockWorkspace(page)
  await workspaceMenuButton(page).click()
  const positioner = page.locator('[data-slot="dropdown-menu-positioner"], [role="presentation"]:has([role="menu"])').first()
  await expect(page.getByRole('menu')).toBeVisible()
  expect(await positioner.evaluate((element) => getComputedStyle(element).zIndex)).toBe('60')
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--z-popover').trim())).toBe('60')
  expect(await page.evaluate(() => ['sidebar', 'sheet', 'dialog', 'alert', 'tooltip', 'toast'].map((name) => getComputedStyle(document.documentElement).getPropertyValue(`--z-${name}`).trim()))).toEqual(['20', '40', '50', '65', '70', '80'])
  expect(await zIndexOf(page, '.ui-tooltip, [data-slot="sidebar-container"]')).not.toBe('auto')
})
