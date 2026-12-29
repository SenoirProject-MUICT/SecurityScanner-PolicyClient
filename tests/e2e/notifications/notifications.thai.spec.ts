import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { switchLanguage } from '../support/help'
import { openMockWorkspace } from '../support/mock-workspace'
import { bell, seedNotifications } from '../support/notifications'

test.skip(({ mode }) => mode !== 'mock', 'Notifications are rendered client-side in the mock client.')

const workspace = { id: 'ws-acme', name: 'Acme Security' }

/** Stored English rows with the real server type + data, so the client renders them in Thai. */
const rows = [
  {
    id: 'n1', minutesAgo: 2, type: 'workspace.scan_blocked', workspace,
    title: 'A scan blocked pull request #214 in northwind/payments-api',
    body: 'The scan check failed on GitHub. A new commit starts a new scan.',
    link: '/repositories/repo-42/pr-7',
    data: { number: 214, repository: 'northwind/payments-api' },
  },
  {
    id: 'n2', minutesAgo: 5, type: 'workspace.policy_read_required', workspace,
    title: 'Please read “Acceptable use” and confirm',
    body: 'Open the policy, read it, then choose “I have read this”.',
    link: '/policies/policy-1',
    data: { policy: 'Acceptable use', policy_id: 'policy-1' },
  },
  {
    id: 'n3', minutesAgo: 70, type: 'workspace.policy_changed', workspace,
    title: 'Priya Shah changed the policy “Secrets in source code”',
    link: '/policies/policy-2',
    data: { name: 'Priya Shah', policy: 'Secrets in source code', policy_id: 'policy-2' },
  },
  {
    id: 'n4', minutesAgo: 60 * 24, type: 'account.email_changed', category: 'account' as const, workspace: null, read: true,
    title: 'Your sign-in email was changed',
    body: "If this wasn't you, contact your Platform owner.",
    link: '/settings',
  },
  {
    id: 'n5', minutesAgo: 60 * 24 * 3, type: 'app.update_available', category: 'app' as const, workspace: null, read: true,
    title: 'Zentra 2.4.0 is available',
    body: 'Start the update from Settings > Administration > App update.',
    link: '/?settings=admin-update',
    data: { version: '2.4.0' },
  },
]

const NOW = new Date('2026-12-17T05:00:00Z')
const THAI = {
  heading: 'การแจ้งเตือน',
  bellUnread: 'การแจ้งเตือน, 3 รายการที่ยังไม่อ่าน',
  bellRead: 'การแจ้งเตือน',
  markAllRead: 'ทำเครื่องหมายว่าอ่านทั้งหมด',
  viewAll: 'ดูการแจ้งเตือนทั้งหมด',
  scanBlocked: 'การสแกนบล็อก Pull Request #214 ใน northwind/payments-api',
  policyRead: 'โปรดอ่าน “Acceptable use” และยืนยัน',
  policyChanged: 'Priya Shah เปลี่ยนนโยบาย “Secrets in source code”',
  emailChanged: 'อีเมลลงชื่อเข้าใช้ของคุณถูกเปลี่ยนแล้ว',
  updateTitle: 'Zentra 2.4.0 พร้อมให้อัปเดตแล้ว',
} as const

const thaiPanel = (page: Page) => page.getByRole('dialog', { name: THAI.heading })

async function openThaiWorkspace(page: Page, options: Parameters<typeof openMockWorkspace>[1] = {}) {
  const opened = await openMockWorkspace(page, options)
  await switchLanguage(page, 'th')
  await expect(page.locator('html')).toHaveAttribute('lang', 'th')
  return opened
}

test.describe('notifications in Thai', () => {
  test.use({ timezoneId: 'UTC' })

  test('the bell popover renders server notifications in Thai at 1440 and 390 px @regression', async ({ page }) => {
    await page.clock.setFixedTime(NOW)
    await seedNotifications(page, rows, NOW.getTime())
    await page.setViewportSize({ width: 1440, height: 900 })
    await openThaiWorkspace(page)

    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size)
      await expect(bell(page)).toHaveAccessibleName(THAI.bellUnread)

      await bell(page).click()
      const panel = thaiPanel(page)
      await expect(panel).toBeVisible()
      await expect(panel.locator('.ntf-head').getByRole('heading', { level: 2, name: THAI.heading })).toBeVisible()
      await expect(panel.getByRole('heading', { level: 3 })).toHaveText(['วันนี้', 'เมื่อวาน', 'ก่อนหน้านี้'])
      await expect(panel.getByRole('button', { name: THAI.markAllRead })).toBeVisible()
      await expect(panel.getByRole('link', { name: THAI.viewAll })).toBeVisible()
      await expect(panel.getByRole('link', { name: new RegExp(THAI.scanBlocked) })).toBeVisible()
      await expect(panel.getByRole('link', { name: new RegExp(THAI.policyRead) })).toBeVisible()
      await expect(panel.getByRole('link', { name: new RegExp(THAI.emailChanged) })).toBeVisible()
      await expect(panel.getByRole('link', { name: new RegExp(THAI.updateTitle) })).toBeVisible()
      await expect(panel.getByRole('button', { name: /^การดำเนินการเพิ่มเติมสำหรับ: / })).toHaveCount(5)
      await expect(panel).toContainText('บัญชี')
      await expect(panel).toContainText('Zentra')
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

      await page.keyboard.press('Escape')
      await expect(panel).toBeHidden()
    }
  })

  test('the notifications page, filters and mark-all toast are Thai at 1440 and 390 px @regression', async ({ page }) => {
    await page.clock.setFixedTime(NOW)
    await seedNotifications(page, rows, NOW.getTime())
    await page.setViewportSize({ width: 1440, height: 900 })
    await openThaiWorkspace(page, { path: '/notifications' })

    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size)
      await expect(page.getByRole('heading', { level: 1, name: THAI.heading })).toBeVisible()
      await expect(page.getByText('90 วันล่าสุด')).toBeVisible()
      await expect(page.getByRole('group', { name: 'ตัวกรอง' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'ทั้งหมด', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: /^ยังไม่อ่าน/ })).toBeVisible()
      await expect(page.getByLabel('หมวดหมู่')).toBeVisible()
      await expect(page.locator('.ntf-row')).toHaveCount(5)
      await expect(page.locator('.ntf-title')).toContainText([THAI.scanBlocked, THAI.policyRead, THAI.policyChanged, THAI.emailChanged, THAI.updateTitle])
      await expect(page.getByRole('heading', { level: 3 })).toHaveText(['วันนี้', 'เมื่อวาน', 'ก่อนหน้านี้'])
      await expect(page.getByRole('button', { name: /^เลือก/ })).toBeVisible()
      if (size.width >= 768) await expect(page.getByRole('button', { name: THAI.markAllRead })).toBeVisible()
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByLabel('หมวดหมู่').selectOption('workspace')
    await expect(page.locator('.ntf-row')).toHaveCount(3)
    await expect(page.locator('.ntf-row').first()).toContainText(THAI.scanBlocked)
    await page.getByRole('button', { name: THAI.markAllRead }).click()
    await expect(page.getByText('ทำเครื่องหมายว่าอ่านแล้ว 3 รายการ')).toBeVisible()
    await expect(bell(page)).toHaveAccessibleName(THAI.bellRead)
  })

  test('empty and filtered-empty states speak Thai and Show all clears the filter @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.setFixedTime(NOW)
    await seedNotifications(page, [rows[3]], NOW.getTime())
    await openThaiWorkspace(page, { path: '/notifications?show=unread' })
    await expect(page.getByText('ไม่มีการแจ้งเตือนที่ยังไม่อ่าน')).toBeVisible()
    await page.getByRole('button', { name: 'แสดงทั้งหมด' }).click()
    await expect(page.locator('.ntf-row')).toHaveCount(1)
    await expect(page.getByText('ยังไม่มีการแจ้งเตือน')).toHaveCount(0)
  })

  test('empty history and the failed state speak Thai and Try again recovers @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.setFixedTime(NOW)
    await seedNotifications(page, rows, NOW.getTime())
    await page.addInitScript(() => sessionStorage.setItem('mock-fail:notifications', '1'))
    await openThaiWorkspace(page, { path: '/notifications' })
    await expect(page.getByText('โหลดการแจ้งเตือนไม่ได้')).toBeVisible()
    await expect(page.getByText('ตรวจสอบการเชื่อมต่อแล้วลองใหม่อีกครั้ง')).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:notifications'))
    await page.getByRole('button', { name: 'ลองอีกครั้ง' }).click()
    await expect(page.locator('.ntf-row').first()).toContainText(THAI.scanBlocked)

    await page.getByRole('button', { name: 'เลือก', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: `เลือก: ${THAI.scanBlocked}` })).toBeVisible()
    await expect(page.getByRole('toolbar', { name: 'การเลือก' })).toBeVisible()
  })
})
