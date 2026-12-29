import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { switchLanguage } from '../support/help'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedNotifications } from '../support/notifications'
import { seedOverview, waitForLoaded } from '../support/overview'
import { seedPlatform } from '../support/platform'
import { settingsPath } from '../workspace-settings/support'

test.skip(({ mode }) => mode !== 'mock', 'Thai text comes from the client locale files in the mock client.')

const SIZES = [
  { name: 'desktop 1440', width: 1440, height: 900, mobile: false },
  { name: 'phone 390', width: 390, height: 844, mobile: true },
] as const

const PREFERENCES_KEY = 'zentra-preferences'

/** Strings that exist only in the Thai locale files; none of them appear in the English bundle. */
const THAI_LOCALE_MARKERS = [
  'ยินดีต้อนรับกลับ',
  'พื้นที่ทำงาน',
  'การตรวจสอบความปลอดภัย',
  'การตั้งค่า',
  'สแกนไม่สำเร็จ',
]

function seedThaiPreference(page: Page) {
  return page.addInitScript((key) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({
      state: { checksLabel: 'pipeline', language: 'th', ownerId: 'mock-e2e-admin' },
      version: 0,
    }))
  }, PREFERENCES_KEY)
}

async function expectNoOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth - root.clientWidth
  }), { message: 'the page must not scroll sideways in Thai' }).toBeLessThanOrEqual(0)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function expectNoRawKeys(page: Page) {
  const text = await page.locator('body').innerText()
  expect(text).not.toMatch(/(?:common|policies|reviews|settings|errors)\.(?:[a-zA-Z0-9_]+\.)*[a-zA-Z0-9_]+/)
  expect(text).not.toMatch(/(?:auth|workspaces|setup|shellCards|overlay|sections)\.[A-Za-z]/)
}

async function expectScreenThai(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('lang', 'th')
  await expectNoRawKeys(page)
  await expectNoOverflow(page)
}

test.describe('Thai language QA sweep', () => {
  test('English and ไทย switch in Settings → Appearance, persist across reload and update html lang @smoke @regression', async ({ page }) => {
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

    const dialog = page.getByRole('dialog', { name: /^(Settings|การตั้งค่า)$/ })
    await expect(dialog).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toBeVisible()
    await expect(dialog.getByRole('heading', { level: 3, name: 'Display' })).toBeVisible()

    await dialog.getByRole('radio', { name: 'ไทย' }).check()
    await expect.poll(() => puts).toEqual([{ language: 'th' }])
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(dialog).toHaveAccessibleName('การตั้งค่า')
    await expect(dialog.getByRole('radiogroup', { name: 'ภาษา' })).toBeVisible()
    await expect(dialog.getByRole('radio', { name: 'ไทย' })).toBeChecked()
    await expect(dialog.getByRole('heading', { level: 3, name: 'การแสดงผล' })).toBeVisible()
    await expect(dialog.getByRole('heading', { level: 3, name: 'การตั้งชื่อ' })).toBeVisible()
    await expect(dialog.getByText('ชื่อส่วนตรวจสอบของ Pull Request')).toBeVisible()
    await expect(dialog.getByText(/ผ่าน 4 รายการ/)).toBeVisible()
    await expect(dialog.getByText('Display')).toHaveCount(0)
    await expect(dialog.getByText('Pick how Zentra looks on this device.')).toHaveCount(0)
    await expect(dialog.getByText('Name for pull request checks')).toHaveCount(0)
    await expectScreenThai(page)

    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    const reloaded = page.getByRole('dialog', { name: /^(Settings|การตั้งค่า)$/ })
    await expect(reloaded).toHaveAccessibleName('การตั้งค่า')
    await expect(reloaded.getByRole('radio', { name: 'ไทย' })).toBeChecked()
    await expectScreenThai(page)

    await reloaded.getByRole('radio', { name: 'English' }).check()
    await expect.poll(() => puts.at(-1)).toEqual({ language: 'en' })
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(reloaded).toHaveAccessibleName('Settings')
  })

  test('when thaiLanguage is off the picker is hidden, the app stays English and no Thai chunk is downloaded @smoke @regression', async ({ page }) => {
    const thaiChunks: string[] = []
    const reads: Promise<void>[] = []
    page.on('response', (response) => {
      if (!/\.(?:js|mjs|json)(?:\?|$)/.test(response.url())) return
      reads.push(response.text().then((body) => {
        if (THAI_LOCALE_MARKERS.some((marker) => body.includes(marker))) thaiChunks.push(response.url())
      }).catch(() => {}))
    })

    await seedPlatform(page, { flags: { thaiLanguage: false } })
    await seedThaiPreference(page)
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })
    await page.waitForLoadState('networkidle')

    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(dialog).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(dialog.getByText('Thai is currently turned off by your platform owner. Your preference is saved.')).toBeVisible()
    await expect(dialog.getByRole('radiogroup', { name: 'Language' })).toHaveCount(0)
    await expect(dialog.getByRole('radio', { name: 'ไทย' })).toHaveCount(0)
    await expect(dialog.getByRole('heading', { level: 1, name: 'Overview' })).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Overview' })).toBeVisible()

    await page.goto(`/${await page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}').workspaces?.[0]?.id ?? '')}/policies`)
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('heading', { level: 1, name: 'Policies', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')

    await Promise.allSettled(reads)
    expect(thaiChunks).toEqual([])
    const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}').state?.language, PREFERENCES_KEY)
    expect(stored).toBe('th')
  })

  for (const size of SIZES) {
    test(`Overview, Policies, Scan trends and Notifications render in Thai without overflow at ${size.name} @${size.mobile ? 'mobile ' : ''}regression`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height })

      await seedOverview(page)
      await switchLanguage(page, 'th')
      await waitForLoaded(page)
      await expect(page.getByRole('heading', { level: 1, name: /^สวัสดีตอน(เช้า|บ่าย|เย็น)/ })).toBeVisible()
      await expect(page.getByRole('button', { name: /30 วันล่าสุด/ })).toBeVisible()
      await expect(page.getByText('Last 30 days')).toHaveCount(0)
      await expect(page.getByText(/to 30/)).toHaveCount(0)
      await expect(page.getByText('more than before').or(page.getByText('fewer than before'))).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Table' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'ตาราง' }).first()).toBeVisible()
      await expectScreenThai(page)

      await page.goto(`/${await page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}').workspaces?.[0]?.id ?? '')}/policies`)
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'นโยบาย', exact: true })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'ค้นหานโยบาย' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'นโยบายใหม่', exact: true })).toBeVisible()
      await expectScreenThai(page)

      await page.goto(`/${await page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}').workspaces?.[0]?.id ?? '')}/scan-trends`)
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'แนวโน้มการสแกน' })).toBeVisible()
      const results = page.getByRole('region', { name: 'ผลลัพธ์', exact: true })
      await expect(results.getByRole('button', { name: 'ตาราง' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Table' })).toHaveCount(0)
      await results.getByRole('button', { name: 'ตาราง' }).click()
      await expect(results.getByRole('table')).toBeVisible()
      await expect(results.getByRole('button', { name: 'แผนภูมิ' })).toBeVisible()
      await expect(page.getByRole('table').getByText('Total', { exact: true })).toHaveCount(0)
      await expectScreenThai(page)

      await seedNotifications(page, [
        {
          id: 'n1',
          type: 'workspace.scan_blocked',
          title: 'A scan blocked pull request #214 in northwind/payments-api',
          body: 'The scan check failed on GitHub. A new commit starts a new scan.',
          data: { number: 214, repository: 'northwind/payments-api' },
        },
      ])
      await openMockWorkspace(page, { path: '/notifications', shell: false })
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'การแจ้งเตือน' })).toBeVisible()
      if (!size.mobile) await expect(page.getByRole('button', { name: 'ทำเครื่องหมายว่าอ่านทั้งหมด' })).toBeVisible()
      else await expect(page.getByRole('button', { name: 'เลือก', exact: true })).toBeVisible()
      await expect(page.getByText('การสแกนบล็อก Pull Request #214 ใน northwind/payments-api')).toBeVisible()
      await expectScreenThai(page)
    })
  }

  for (const size of SIZES) {
    test(`Repositories, Security reviews and Workspace management render in Thai without overflow at ${size.name} @${size.mobile ? 'mobile ' : ''}regression`, async ({ team }) => {
      const page = await team.as('owner')
      await page.setViewportSize({ width: size.width, height: size.height })

      await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
      await expect(page.getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
      await page.getByRole('button', { name: 'Connect GitHub' }).click()
      await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
      await switchLanguage(page, 'th')

      await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
      await expect(page.getByRole('searchbox', { name: 'กรอง Repository' })).toBeVisible()
      await expect(page.getByRole('tab', { name: /merge แล้ว/ })).toBeVisible()
      await expect(page.getByRole('tab', { name: /\bmerged\b/ })).toHaveCount(0)
      await expect(page.getByText('Synced a few seconds ago')).toHaveCount(0)
      await expect(page.getByText(/hours? ago|minutes? ago|days? ago/)).toHaveCount(0)
      await expect(page.getByText('Scanner needs attention: the TypeSafe key is missing')).toHaveCount(0)
      await expect(page.getByText(/ตัวสแกนต้องดูแล/).first()).toBeVisible()
      await expect(page.getByText('ไม่มีตัวสแกน')).toBeVisible()
      await expect(page.getByText('GitHub connected')).toHaveCount(0)
      await expect(page.getByText(/ซิงก์/).first()).toBeVisible()
      await expectScreenThai(page)

      await page.goto(`/${team.workspaceId}/security-reviews`)
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'การตรวจสอบความปลอดภัย' })).toBeVisible()
      await expect(page.getByRole('list', { name: 'การตรวจสอบความปลอดภัย' })).toBeVisible()
      await expect(page.getByText(/minutes? ago|hours? ago|days? ago/)).toHaveCount(0)
      await expect(page.getByText(/ที่ผ่านมา|ที่แล้ว|เมื่อวาน|วันนี้/).first()).toBeVisible()
      await expectScreenThai(page)

      await page.goto(settingsPath(team.workspaceId, 'general'))
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'ทั่วไป', exact: true })).toBeVisible()
      if (!size.mobile) {
        const nav = page.getByRole('navigation', { name: 'การตั้งค่าพื้นที่ทำงาน' })
        await expect(nav.getByRole('link', { name: 'ทั่วไป', exact: true })).toBeVisible()
        await expect(nav.getByRole('link', { name: 'สมาชิก', exact: true })).toBeVisible()
      }
      await expect(page.getByText('people in this workspace')).toHaveCount(0)
      await expectScreenThai(page)

      await page.goto(settingsPath(team.workspaceId, 'notifications'))
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'การแจ้งเตือน', exact: true })).toBeVisible()
      await expect(page.getByText('A member joins')).toHaveCount(0)
      await expect(page.getByText('A scan blocks a pull request')).toHaveCount(0)
      await expect(page.getByText('A policy waits for approval')).toHaveCount(0)
      await expect(page.getByText('The person who owns this workspace and manages its members, settings and GitHub connection.')).toHaveCount(0)
      await expect(page.getByText('มีสมาชิกเข้าร่วม')).toBeVisible()
      await expect(page.getByText('การสแกนบล็อก Pull Request')).toBeVisible()
      await expect(page.getByText('นโยบายรอการอนุมัติ')).toBeVisible()
      await expect(page.getByRole('checkbox', { name: 'การสแกนบล็อก Pull Request: เจ้าของ' })).toBeVisible()
      await expectScreenThai(page)

      await page.goto(settingsPath(team.workspaceId, 'integrations'))
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'การผสานรวม', exact: true })).toBeVisible()
      await expect(page.getByText(/Connected since/)).toHaveCount(0)
      await expect(page.getByText('Manage on GitHub')).toHaveCount(0)
      await expect(page.getByRole('button', { name: /Disconnect/ })).toHaveCount(0)
      await expect(page.getByText('Organization')).toHaveCount(0)
      await expect(page.getByText(/เชื่อมต่อแล้ว ตั้งแต่/)).toBeVisible()
      await expect(page.getByRole('link', { name: /จัดการ.*บน GitHub/ })).toBeVisible()
      await expect(page.getByRole('button', { name: /ตัดการเชื่อมต่อ/ })).toBeVisible()
      await expectScreenThai(page)
    })
  }

  for (const size of SIZES) {
    test(`Settings renders in Thai without overflow at ${size.name} @${size.mobile ? 'mobile ' : ''}regression`, async ({ team }) => {
      const page = await team.as('owner')
      await page.setViewportSize({ width: size.width, height: size.height })

      await page.goto(`/${team.workspaceId}?settings=account`)
      await switchLanguage(page, 'th')
      const dialog = page.getByRole('dialog', { name: 'การตั้งค่า' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('heading', { level: 2, name: 'บัญชี' })).toBeVisible()
      await expect(dialog.getByText('Photo', { exact: true })).toHaveCount(0)
      await expect(dialog.getByText('Name', { exact: true })).toHaveCount(0)
      await expect(dialog.getByText('Email', { exact: true })).toHaveCount(0)
      await expect(dialog.getByText('Password', { exact: true })).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'Upload photo', exact: true })).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'Change password' })).toHaveCount(0)
      await expect(dialog.getByText('Where you’re signed in')).toHaveCount(0)
      await expect(dialog.getByText('Confirm it so you can reset your password.')).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: /อัปโหลด|เปลี่ยนรูป/ }).first()).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'เปลี่ยนรหัสผ่าน' })).toBeVisible()
      await expect(dialog.getByRole('heading', { level: 3, name: 'อุปกรณ์ที่ลงชื่อเข้าใช้อยู่' })).toBeVisible()
      await dialog.getByRole('button', { name: 'เปลี่ยนรหัสผ่าน' }).click()
      await expect(dialog.getByLabel('รหัสผ่านปัจจุบัน', { exact: true })).toBeVisible()
      await expect(dialog.getByLabel('รหัสผ่านใหม่', { exact: true })).toBeVisible()
      await expect(dialog.getByLabel('ยืนยันรหัสผ่านใหม่', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog.getByLabel('รหัสผ่านปัจจุบัน', { exact: true })).toHaveCount(0)
      await expectScreenThai(page)

      await page.goto(`/${team.workspaceId}?settings=appearance`)
      await switchLanguage(page, 'th')
      const appearance = page.getByRole('dialog', { name: 'การตั้งค่า' })
      await expect(appearance.getByRole('heading', { level: 2, name: 'รูปลักษณ์' })).toBeVisible()
      await expect(appearance.getByRole('heading', { level: 3, name: 'การแสดงผล' })).toBeVisible()
      await expect(appearance.getByRole('heading', { level: 3, name: 'การตั้งชื่อ' })).toBeVisible()
      await expect(appearance.getByText('Display')).toHaveCount(0)
      await expect(appearance.getByText('Naming')).toHaveCount(0)
      await expect(appearance.getByText('Theme', { exact: true })).toHaveCount(0)
      await expect(appearance.getByText('Pick how Zentra looks on this device.')).toHaveCount(0)
      await expectScreenThai(page)

      await page.goto(`/${team.workspaceId}?settings=notifications`)
      await switchLanguage(page, 'th')
      const notifications = page.getByRole('dialog', { name: 'การตั้งค่า' })
      await expect(notifications.getByRole('heading', { level: 2, name: 'การแจ้งเตือน' })).toBeVisible()
      await expect(notifications.getByText('App notifications')).toHaveCount(0)
      await expect(notifications.getByText('Workspace notifications')).toHaveCount(0)
      await expect(notifications.getByText('Account & security')).toHaveCount(0)
      await expect(notifications.getByText('Zentra updates, maintenance and new releases.')).toHaveCount(0)
      await expect(notifications.getByText('การแจ้งเตือนในแอป')).toBeVisible()
      await expect(notifications.getByText('การแจ้งเตือนพื้นที่ทำงาน')).toBeVisible()
      await expect(notifications.getByText('บัญชีและความปลอดภัย')).toBeVisible()
      await expectScreenThai(page)
    })
  }

  for (const size of SIZES) {
    test(`Help renders Thai pages, falls back to English without overflow at ${size.name} @${size.mobile ? 'mobile ' : ''}regression`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      await page.goto('/help/api')
      await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
      await switchLanguage(page, 'th')
      await expect(page.locator('html')).toHaveAttribute('lang', 'th')
      await expect(page.getByRole('heading', { level: 1, name: 'ดึงนโยบายทั้งหมดในครั้งเดียว' })).toBeVisible()
      await expect(page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'ตัวสแกน (Scanner)' })).toBeVisible()
      await expectNoOverflow(page)

      // docs/help/channels/README.md has no Thai file yet: it falls back to English under lang="th".
      await page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'Channels' }).click()
      await expect(page).toHaveURL(/\/help\/channels$/)
      await expect(page.getByRole('heading', { level: 1, name: 'Connect Slack and Discord channels' })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('lang', 'th')
      await expectNoOverflow(page)
    })
  }
})
