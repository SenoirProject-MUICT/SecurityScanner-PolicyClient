import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The language picker is drawn by the mock client.')

const PREFERENCES_KEY = 'zentra-preferences'

function seedThaiPreference(page: import('@playwright/test').Page) {
  return page.addInitScript((key) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({
      state: { checksLabel: 'pipeline', language: 'th', ownerId: 'mock-e2e-admin' },
      version: 0,
    }))
  }, PREFERENCES_KEY)
}

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page, width: number) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
}

async function expectNoRawKeyText(page: import('@playwright/test').Page) {
  const text = await page.locator('body').innerText()
  expect(text).not.toMatch(/(?:auth|workspaces|setup|shellCards)\.[A-Za-z]+/)
}

test.describe('Thai language picker', () => {
  test('switches English and ไทย in Appearance and saves through /me/preferences when the flag is on @regression', async ({ page }) => {
    let savedLanguage: 'en' | 'th' = 'en'
    const puts: unknown[] = []
    await page.route('**/api/v1/me/preferences', (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as { language?: 'en' | 'th' }
        puts.push(body)
        if (body.language) savedLanguage = body.language
      }
      return route.fulfill({
        json: { checksLabel: 'pipeline', language: savedLanguage, effectiveLanguage: savedLanguage },
        headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*' },
      })
    })
    await seedPlatform(page, { flags: { thaiLanguage: true } })
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(dialog.getByRole('radio', { name: 'English' })).toBeChecked()

    await dialog.getByRole('radio', { name: 'ไทย' }).check()
    await expect.poll(() => puts).toEqual([{ language: 'th' }])
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(dialog.getByRole('radiogroup', { name: 'ภาษา' })).toBeVisible()
    await expect(dialog.getByRole('radio', { name: 'ไทย' })).toBeChecked()

    await page.reload()
    const reloaded = settingsDialog(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(reloaded.getByRole('radio', { name: 'ไทย' })).toBeChecked()

    await reloaded.getByRole('radio', { name: 'English' }).check()
    await expect.poll(() => puts.at(-1)).toEqual({ language: 'en' })
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })


  test('overlapping Thai then English choices are written one at a time so English wins @regression', async ({ page }) => {
    let saved: 'en' | 'th' = 'en'
    let active = 0
    let maxActive = 0
    const writes: string[] = []
    await page.route('**/api/v1/me/preferences', async (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as { language?: 'en' | 'th' }
        if (body.language) {
          writes.push(body.language)
          active += 1
          maxActive = Math.max(maxActive, active)
          if (body.language === 'th') await new Promise((resolve) => setTimeout(resolve, 400))
          saved = body.language
          active -= 1
        }
      }
      return route.fulfill({
        json: { checksLabel: 'pipeline', language: saved, effectiveLanguage: saved },
        headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*' },
      })
    })
    await seedPlatform(page, { flags: { thaiLanguage: true } })
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toBeVisible()

    await dialog.getByRole('radio', { name: 'ไทย' }).check()
    await dialog.getByRole('radio', { name: 'English' }).check()
    await expect.poll(() => ({ writes, maxActive, saved })).toEqual({ writes: ['th', 'en'], maxActive: 1, saved: 'en' })
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(dialog.getByRole('radio', { name: 'English' })).toBeChecked()
  })

  test('a rejected Thai choice restores the confirmed preference and hides the picker after refreshing the flag @regression', async ({ page }) => {
    let flagOn = true
    let publicCalls = 0
    let saved: 'en' | 'th' = 'en'
    await page.route('**/api/v1/features/public', (route) => {
      publicCalls += 1
      return route.fulfill({ json: { thaiLanguage: flagOn } })
    })
    await page.route('**/api/v1/me/preferences', (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as { language?: 'en' | 'th' }
        if (body.language === 'th') {
          flagOn = false
          return route.fulfill({
            status: 403,
            json: { detail: 'Thai language is currently turned off.' },
            headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*' },
          })
        }
        if (body.language) saved = body.language
      }
      return route.fulfill({
        json: { checksLabel: 'pipeline', language: saved, effectiveLanguage: saved === 'th' && flagOn ? 'th' : 'en' },
        headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*' },
      })
    })
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toBeVisible()

    await dialog.getByRole('radio', { name: 'ไทย' }).click()
    await expect.poll(() => publicCalls).toBeGreaterThanOrEqual(2)
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('zentra-preferences') ?? '{}')?.state?.language)).toBe('en')
  })

  test('is hidden and keeps English when the flag is off, even with a saved Thai preference @regression', async ({ page }) => {
    await seedPlatform(page, { flags: { thaiLanguage: false } })
    await seedThaiPreference(page)
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Thai is currently turned off by your platform owner. Your preference is saved.')).toBeVisible()
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toHaveCount(0)
    await expect(dialog.getByRole('radio', { name: 'ไทย' })).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('Login and Sidebar render in Thai at 1440 and 390 px @mobile @regression', async ({ page }) => {
    await seedPlatform(page, { flags: { thaiLanguage: true } })
    await seedThaiPreference(page)

    // Login at desktop 1440.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/login')
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(page.getByRole('heading', { level: 2, name: 'ยินดีต้อนรับกลับ' })).toBeVisible()
    await expect(page.getByLabel('ที่อยู่อีเมล')).toBeVisible()
    await expect(page.getByLabel('รหัสผ่าน', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'ลงชื่อเข้าใช้' })).toBeVisible()
    await expectNoRawKeyText(page)
    await expectNoHorizontalOverflow(page, 1440)

    // Login at phone 390.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(page.getByRole('heading', { level: 2, name: 'ยินดีต้อนรับกลับ' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'ลงชื่อเข้าใช้' })).toBeVisible()
    await expectNoRawKeyText(page)
    await expectNoHorizontalOverflow(page, 390)

    // Sidebar at desktop 1440.
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMockWorkspace(page, { shell: false })
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    const sidebar = page.locator('.app-sidebar')
    const nav = sidebar.getByRole('navigation', { name: 'หลัก' })
    await expect(nav.getByRole('link', { name: 'ภาพรวม' })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'นโยบาย', exact: true })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'การตรวจสอบความปลอดภัย' })).toBeVisible()
    await expect(sidebar.getByRole('button', { name: 'ค้นหา Zentra' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'เปิด-ปิดแถบด้านข้าง' })).toBeVisible()
    await expectNoRawKeyText(page)
    await expectNoHorizontalOverflow(page, 1440)

    // Sidebar drawer at phone 390.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await page.getByRole('button', { name: 'เปิด-ปิดแถบด้านข้าง' }).click()
    const drawer = page.locator('.app-sidebar')
    const drawerNav = drawer.getByRole('navigation', { name: 'หลัก' })
    await expect(drawerNav.getByRole('link', { name: 'ภาพรวม' })).toBeVisible()
    await expect(drawerNav.getByRole('link', { name: 'นโยบาย', exact: true })).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'ค้นหา Zentra' })).toBeVisible()
    await expectNoRawKeyText(page)
    await expectNoHorizontalOverflow(page, 390)
  })
})
