import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { menuItem, navLink, profileMenuButton, quickSettingsButton, sidebarToggle, workspaceMenuButton } from '../support/sidebar'
import { settleLayout } from '../support/settings'

const longName = 'The Very Long Security Engineering Workspace Of The Platform Team'

/** True when the text inside the element sits on one line (the range has one client rect row). */
async function isOneLine(locator: Locator) {
  return locator.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)))
    // Icon and label share a row, so one distinct top (±2px) means no wrapping.
    return [...tops].every((top) => Math.abs(top - [...tops][0]) <= 4)
  })
}

const css = (locator: Locator, prop: string) => locator.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), prop)

async function openDesktopMenu(page: Page) {
  await workspaceMenuButton(page).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await settleLayout(page)
}

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test.describe('Workspace menu: sidebar entries moved here', () => {
  test('the sidebar has no Members or Settings entry, wide or collapsed @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(navLink(page, 'Policies')).toBeVisible()
    for (const name of ['Members', 'Settings']) await expect(navLink(page, name)).toHaveCount(0)
    await sidebarToggle(page).click()
    for (const name of ['Members', 'Settings']) await expect(navLink(page, name)).toHaveCount(0)
  })

  test('Settings opens Workspace settings and the footer keeps Account and Quick settings @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await openDesktopMenu(page)
    await menuItem(page, 'Settings').click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=general$`))
    await expect(page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Members', exact: true })).toBeVisible()
    await profileMenuButton(page).click()
    await expect(menuItem(page, 'Account')).toBeVisible()
    await page.keyboard.press('Escape')
    await quickSettingsButton(page).click()
    await expect(menuItem(page, 'Settings')).toBeVisible()
  })
})

test.describe('Workspace menu: it looks and behaves clickable', () => {
  test('the invite icon and every row have a pointer, a hover change and a visible keyboard focus @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await openDesktopMenu(page)
    const menu = page.getByRole('menu')
    const targets = [menuItem(page, 'Settings'), menuItem(page, 'Invite people'), menu.getByRole('menuitemradio', { name: 'E2E workspace' }), menuItem(page, 'All workspaces')]
    for (const target of targets) {
      await expect(target).toHaveCSS('cursor', 'pointer')
      // Park the pointer on the menu header so the target starts at rest.
      await menu.locator('.shell-menu-header').hover()
      const rest = await css(target, 'background-color')
      await target.hover()
      await expect.poll(() => css(target, 'background-color')).not.toBe(rest)
    }
    // Keyboard focus: the highlighted item shows an outline, not only a tint.
    await menu.locator('.shell-menu-header').hover()
    await page.keyboard.press('Escape')
    await workspaceMenuButton(page).press('Enter')
    await expect(menuItem(page, 'Invite people')).toBeFocused()
    await expect(menuItem(page, 'Invite people')).not.toHaveCSS('outline-style', 'none')
    await page.keyboard.press('ArrowDown')
    await expect(menuItem(page, 'Settings')).toBeFocused()
    await expect(menuItem(page, 'Settings')).not.toHaveCSS('outline-style', 'none')
    await expect(menuItem(page, 'Settings')).not.toHaveCSS('outline-width', '0px')
  })

  test('the invite icon reads at full text contrast and sits right of the title @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await openDesktopMenu(page)
    const action = menuItem(page, 'Invite people')
    const title = page.getByRole('menu').locator('.shell-menu-header-copy')
    expect((await action.boundingBox())!.x).toBeGreaterThan((await title.boundingBox())!.x)
    await expect(action).toHaveText('')
    const primary = await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--text-primary)'
      document.body.append(probe)
      const value = getComputedStyle(probe).color
      probe.remove()
      return value
    })
    await expect(action).toHaveCSS('color', primary)
  })

  test('arrow keys walk every row, Escape closes and returns focus @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await workspaceMenuButton(page).press('Enter')
    await expect(menuItem(page, 'Invite people')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menuItem(page, 'Settings')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menuItem(page, /What’s new/)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitemradio', { name: 'E2E workspace' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menuItem(page, 'API keys')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menuItem(page, 'All workspaces')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(workspaceMenuButton(page)).toBeFocused()
  })

  test('marks the current workspace with a check @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await openDesktopMenu(page)
    const current = page.getByRole('menuitemradio', { name: 'E2E workspace' })
    await expect(current).toHaveAttribute('aria-checked', 'true')
    await expect(current.locator('.absolute svg')).toBeVisible()
  })
})

test.describe('Workspace menu: labels stay on one line', () => {
  test('Settings is one line and Invite people stays an icon on desktop with a long name @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMockWorkspace(page, { workspaceName: longName })
    await openDesktopMenu(page)
    const settings = menuItem(page, 'Settings')
    expect(await isOneLine(settings)).toBe(true)
    expect(Math.round((await settings.boundingBox())!.height)).toBeLessThanOrEqual(40)
    // Invite people is an icon, so the title keeps the width it needs.
    expect(Math.round((await menuItem(page, 'Invite people').boundingBox())!.width)).toBe(32)
    const heading = page.getByRole('menu').locator('.shell-menu-header-copy strong')
    await expect(heading).toHaveCSS('text-overflow', 'ellipsis')
    expect(await heading.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    expect(await isOneLine(heading)).toBe(true)
  })

  test('the phone sheet keeps Settings on one line and the invite icon 44px, with a long name @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page, { workspaceName: longName })
    await sidebarToggle(page).click()
    await workspaceMenuButton(page).click()
    const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
    await expect(sheet).toBeVisible()
    for (const [role, name] of [['link', 'Settings'], ['button', 'Invite people']] as const) {
      const action = sheet.getByRole(role, { name, exact: true })
      expect(await isOneLine(action)).toBe(true)
      expect(Math.round((await action.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
      await expect(action).toHaveCSS('cursor', 'pointer')
    }
    const heading = sheet.locator('.shell-menu-header-copy strong')
    expect(await isOneLine(heading)).toBe(true)
    const rows = sheet.locator('.shell-sheet-row')
    for (const row of await rows.all()) expect(Math.round((await row.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
  })

  test('the collapsed rail opens the same menu with the same one-line actions @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await openDesktopMenu(page)
    expect(await isOneLine(menuItem(page, 'Settings'))).toBe(true)
  })
})
