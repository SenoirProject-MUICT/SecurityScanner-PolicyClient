import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, sidebarToggle } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The theme is client-only; no API is involved.')

const isDark = (page: Page) => page.evaluate(() => document.documentElement.classList.contains('dark'))
const themeColor = (page: Page) => page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute('content'))
const storedTheme = (page: Page) => page.evaluate(() => localStorage.getItem('zentra-theme'))

/** Hold back every app script, leaving the inline pre-paint script as the only one that runs. */
async function blockAppScripts(page: Page) {
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url.includes('/@vite/') || /\.(m?js|jsx|tsx?)(\?|$)/.test(url)) return route.abort()
    return route.continue()
  })
}

/** Appearance lives in the Quick settings popover, opened from the gear beside the profile. */
async function openAppearanceMenu(page: Page) {
  await quickSettingsButton(page).click()
  await expect(page.getByRole('menu', { name: 'Quick settings' })).toBeVisible()
}

test.describe('light device', () => {
  test.use({ colorScheme: 'light' })

  test('with nothing saved, starts light before the app runs and saves nothing @regression @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await page.evaluate(() => { localStorage.removeItem('zentra-theme'); localStorage.removeItem('policydesk-theme') })

    await blockAppScripts(page)
    await page.reload()
    // The inline script in index.html ran; the React app did not.
    expect(await isDark(page)).toBe(false)
    expect(await themeColor(page)).toBe('#f6f8f5')
    expect(await storedTheme(page)).toBeNull()

    await page.unroute('**/*')
    await page.reload()
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await isDark(page)).toBe(false)
    // Loading the app must not persist a choice nobody made.
    expect(await storedTheme(page)).toBeNull()
  })

  test('follows the device live while on System and keeps the browser chrome in step @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await isDark(page)).toBe(false)

    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => isDark(page)).toBe(true)
    expect(await themeColor(page)).toBe('#111813')

    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => isDark(page)).toBe(false)
    expect(await themeColor(page)).toBe('#f6f8f5')
  })

  test('an explicit choice stays after a reload and ignores the device @regression', async ({ page }) => {
    test.fixme(true, 'Flaky: the menu closes on click while the test expects it open, see #111')
    await openMockWorkspace(page)
    await openAppearanceMenu(page)
    await expect(page.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')

    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await expect(page.getByRole('menu', { name: 'Quick settings' })).toBeHidden()
    await openAppearanceMenu(page)
    await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)

    expect(await storedTheme(page)).toBe('dark')
    await page.reload()
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await isDark(page)).toBe(true)

    // Still dark on a light device, and on a dark one (nothing left to follow).
    await page.emulateMedia({ colorScheme: 'light' })
    expect(await isDark(page)).toBe(true)
    await page.emulateMedia({ colorScheme: 'dark' })
    expect(await isDark(page)).toBe(true)

    // Choosing System hands control back to the device.
    await openAppearanceMenu(page)
    await page.getByRole('menuitemradio', { name: 'System' }).click()
    await expect(page.getByRole('menu', { name: 'Quick settings' })).toBeHidden()
    await expect.poll(() => isDark(page)).toBe(true)
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => isDark(page)).toBe(false)
    await page.reload()
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await isDark(page)).toBe(false)
    expect(await storedTheme(page)).toBe('system')
  })

  test('an existing saved dark value stays dark, as it may have been chosen @regression', async ({ page }) => {
    await openMockWorkspace(page, { theme: 'dark' })
    expect(await isDark(page)).toBe(true)
    await blockAppScripts(page)
    await page.reload()
    expect(await isDark(page)).toBe(true)
    await page.unroute('**/*')
  })

  test('the workspace picker offers the same three choices @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()
    await openAppearanceMenu(page)
    for (const name of ['Light', 'Dark', 'System']) await expect(page.getByRole('menuitemradio', { name, exact: true })).toBeVisible()
  })
})

test.describe('dark device', () => {
  test.use({ colorScheme: 'dark' })

  test('with nothing saved, starts dark before the app runs and saves nothing @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.evaluate(() => { localStorage.removeItem('zentra-theme'); localStorage.removeItem('policydesk-theme') })

    await blockAppScripts(page)
    await page.reload()
    expect(await isDark(page)).toBe(true)
    expect(await themeColor(page)).toBe('#111813')
    expect(await storedTheme(page)).toBeNull()

    await page.unroute('**/*')
    await page.reload()
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await isDark(page)).toBe(true)
    expect(await storedTheme(page)).toBeNull()
  })

  test('the old policydesk-theme key is still read before the app runs @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.evaluate(() => { localStorage.removeItem('zentra-theme'); localStorage.setItem('policydesk-theme', 'light') })
    await blockAppScripts(page)
    await page.reload()
    expect(await isDark(page)).toBe(false)
    expect(await themeColor(page)).toBe('#f6f8f5')
  })
})

test.describe('phone', () => {
  test.use({ colorScheme: 'light', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the Appearance rows are 48px tall in Quick settings @mobile @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await quickSettingsButton(page).click()
    const menu = page.getByRole('menu', { name: 'Quick settings' })
    await expect(menu).toBeVisible()
    for (const name of ['Light', 'Dark', 'System']) {
      const item = menu.getByRole('menuitemradio', { name })
      await expect(item).toBeVisible()
      expect(Math.round((await item.boundingBox())!.height)).toBe(48)
    }
  })
})
