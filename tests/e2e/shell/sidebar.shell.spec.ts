import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { brandLink, navLink, profileMenuButton, sidebarNav, workspaceMenuButton } from '../support/sidebar'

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
    for (const name of ['Account settings', 'App settings', 'Sign out']) await expect(menu.getByRole('menuitem', { name })).toBeVisible()
  })

  test('opens by keyboard and returns focus on Escape @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await profileMenuButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeFocused()

    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'App settings' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(profileMenuButton(page)).toBeFocused()
  })

  test('opens App settings at the workspace route @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'App settings' }).click()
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
    await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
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
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=general$`))
  })
})
