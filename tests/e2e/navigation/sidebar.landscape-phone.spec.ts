import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink, sidebarNav, sidebarToggle } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar is drawn by the mock client; no API is involved.')

const PHONE_LAYOUT = '(max-width: 767px), (max-height: 480px) and (pointer: coarse)'

test.describe('Phone held sideways', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })

  test('shows the drawer, not the desktop sidebar, with reachable 44px rows @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    // 844px is above the old 768px breakpoint; only the coarse pointer says this is a phone.
    expect(await page.evaluate((query) => matchMedia(query).matches, PHONE_LAYOUT)).toBe(true)

    // Closed at first: no drawer, and none of the desktop sidebar's rows on screen.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0)

    await sidebarToggle(page).click()
    const drawer = page.getByRole('dialog')
    await expect(drawer).toBeVisible()

    const overview = navLink(page, 'Overview')
    await expect(overview).toBeVisible()
    expect(Math.round((await overview.boundingBox())!.height)).toBe(44)
    expect(Math.round((await page.getByRole('button', { name: /^Workspace menu/ }).boundingBox())!.height)).toBe(56)

    // The last destination sits below the fold in a 390px-tall drawer; it is reachable by scrolling the menu.
    const menu = page.locator('[data-mobile="true"] .app-sidebar-content')
    const codeReview = navLink(page, 'Code review')
    await menu.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect(codeReview).toBeVisible()
    await codeReview.click()
    await expect(page).toHaveURL(/\/repositories$/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

test.describe('Not a phone', () => {
  test('keeps the desktop sidebar in a short window with a mouse @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 400 })
    await openMockWorkspace(page)
    expect(await page.evaluate((query) => matchMedia(query).matches, PHONE_LAYOUT)).toBe(false)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('[data-slot="sidebar"][data-state]')).toHaveCount(1)
    const row = navLink(page, 'Overview')
    await expect(row).toBeVisible()
    expect(Math.round((await row.boundingBox())!.height)).toBe(32)
  })

  test('keeps the desktop sidebar on a 768x1024 tablet @regression', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 })
    await openMockWorkspace(page)
    expect(await page.evaluate((query) => matchMedia(query).matches, PHONE_LAYOUT)).toBe(false)
    await expect(page.locator('[data-slot="sidebar"][data-state]')).toHaveCount(1)
    await expect(sidebarNav(page)).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})
