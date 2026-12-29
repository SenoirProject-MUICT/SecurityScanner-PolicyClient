import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { daysFromNow, makeKey, seedApiKeys } from '../support/api-keys'
import { expect, test } from '../support/fixtures'
import { switchLanguage } from '../support/help'
import { mockTraining } from '../training-data/support'
import { settingsPath } from '../workspace-settings/support'

test.skip(({ mode }) => mode !== 'mock', 'Thai text comes from the client locale files in the mock client.')

const SIZES = [
  { name: 'desktop 1440', width: 1440, height: 900 },
  { name: 'phone 390', width: 390, height: 844 },
] as const

async function expectNoRawKeyText(page: Page) {
  const text = await page.locator('body').innerText()
  expect(text).not.toMatch(/(?:overlay|sections|workspace\.(?:general|danger|members)|apiKeys|auditLog|trainingData|notificationChannels)\.[A-Za-z]/)
}

async function settingsInThai(page: Page, phone: boolean) {
  const workspaceId = await workspaceIdOf(page)
  if (phone) {
    await page.goto(`/${workspaceId}?settings=`)
    await switchLanguage(page, 'th')
    const dialog = page.getByRole('dialog', { name: 'การตั้งค่า', exact: true })
    await expect(dialog.getByRole('heading', { level: 2, name: 'การตั้งค่า' }).first()).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'บัญชี', exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'รูปลักษณ์', exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'เกี่ยวกับ', exact: true })).toBeVisible()
    const search = dialog.getByRole('combobox', { name: 'ค้นหาการตั้งค่า' })
    await search.fill('รหัสผ่าน')
    await expect(dialog.getByRole('option', { name: 'รหัสผ่าน, บัญชี' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog.getByRole('button', { name: 'ปิดการตั้งค่า' })).toBeVisible()
    await expectNoRawKeyText(page)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    return
  }
  await page.goto(`/${workspaceId}?settings=account`)
  await switchLanguage(page, 'th')

  const dialog = page.getByRole('dialog', { name: 'การตั้งค่า', exact: true })
  await expect(dialog.getByRole('heading', { level: 2, name: 'บัญชี' })).toBeVisible()
  await expect(dialog.getByRole('tab', { name: 'บัญชี', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.getByRole('tab', { name: 'รูปลักษณ์', exact: true })).toBeVisible()
  await expect(dialog.getByRole('tab', { name: 'การแจ้งเตือน', exact: true })).toBeVisible()
  await expect(dialog.getByRole('tab', { name: 'มีอะไรใหม่', exact: true })).toBeVisible()
  await expect(dialog.getByRole('tab', { name: 'เกี่ยวกับ', exact: true })).toBeVisible()

  // Thai settings search finds an English row through its translated label.
  const search = dialog.getByRole('combobox', { name: 'ค้นหาการตั้งค่า' })
  await search.fill('รหัสผ่าน')
  await expect(dialog.getByRole('option', { name: 'รหัสผ่าน, บัญชี' })).toBeVisible()
  await page.keyboard.press('Escape')

  await dialog.getByRole('tab', { name: 'เกี่ยวกับ', exact: true }).click()
  await expect(dialog.getByRole('heading', { level: 2, name: 'เกี่ยวกับ' })).toBeVisible()
  await expect(dialog.getByText('เวอร์ชัน', { exact: true }).first()).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'เปิดมีอะไรใหม่' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'ปิดการตั้งค่า' })).toBeVisible()
  await expectNoRawKeyText(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function workspaceManagementInThai(page: Page, workspaceId: string, phone: boolean) {
  await page.goto(phone ? settingsPath(workspaceId) : settingsPath(workspaceId, 'general'))
  await switchLanguage(page, 'th')

  await expect(page.getByRole('heading', { level: 1, name: phone ? 'การตั้งค่า' : 'ทั่วไป', exact: true })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'การตั้งค่าพื้นที่ทำงาน' })
  await expect(nav.getByRole('link', { name: 'ทั่วไป', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'สมาชิก', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'การอนุมัติ', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'การผสานรวม', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'ประกาศ', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'ข้อมูลสำหรับฝึกโมเดล', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'พื้นที่อันตราย', exact: true })).toBeVisible()
  await expectNoRawKeyText(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  if (phone) {
    await page.goto(settingsPath(workspaceId, 'general'))
    await switchLanguage(page, 'th')
    await expect(page.getByRole('heading', { level: 1, name: 'ทั่วไป', exact: true })).toBeVisible()
  }
  await expect(page.getByLabel('ชื่อพื้นที่ทำงาน')).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'รายละเอียด', exact: true })).toBeVisible()
  await expectNoRawKeyText(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

  await page.goto(settingsPath(workspaceId, 'members'))
  await switchLanguage(page, 'th')
  await expect(page.getByRole('heading', { level: 1, name: 'สมาชิก', exact: true })).toBeVisible()
  await expect(page.getByRole('searchbox', { name: 'กรองสมาชิก' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'เชิญผู้คน' }).or(page.getByRole('button', { name: 'เชิญผู้คน' }))).toBeVisible()
  await expectNoRawKeyText(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function apiKeysInThai(page: Page, workspaceId: string) {
  await page.goto(`/${workspaceId}/api-keys`)
  await switchLanguage(page, 'th')

  await expect(page.getByRole('heading', { level: 1, name: 'API Key', exact: true })).toBeVisible()
  await expect(page.getByText('คีย์แบบอ่านอย่างเดียวสำหรับเครื่องมือของคุณ')).toBeVisible()
  await expect(page.getByRole('button', { name: 'สร้าง API Key' })).toBeVisible()
  await expect(page.getByRole('tab', { name: /ใช้งานอยู่/ })).toBeVisible()
  await expect(page.getByRole('tab', { name: /ไม่ได้ใช้ใน 90 วัน/ })).toBeVisible()
  await expect(page.getByRole('tab', { name: /ถูกเพิกถอนและหมดอายุ|ประวัติ/ })).toBeVisible()
  await expect(page.getByText('SIEM export')).toBeVisible()
  await expect(page.getByText(/คีย์ที่ใช้งานอยู่/)).toBeVisible()
  await expectNoRawKeyText(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function trainingDataInThai(page: Page, workspaceId: string) {
  await page.goto(`/${workspaceId}/training-data`)
  await switchLanguage(page, 'th')

  await expect(page.getByRole('heading', { level: 1, name: 'ข้อมูลสำหรับฝึกโมเดล', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'ตัวกรอง', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'ดาวน์โหลด', exact: true })).toBeVisible()
  await expect(page.getByText('knowledge/pricing.md')).toBeVisible()
  await expect(page.getByText('ตัวสแกน', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('มนุษย์', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/ต้องตรวจสอบ/)).toBeVisible()
  await expect(page.getByText(/มีความเสี่ยง/).first()).toBeVisible()
  await expect(page.getByText(/ความไม่ตรงกัน · ตัวสแกนตรวจไม่พบ/)).toBeVisible()

  await page.getByRole('button', { name: 'ตัวกรอง', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'ตัวกรอง' })
  await expect(sheet.getByText('การตัดสินของมนุษย์')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'ใช้ตัวกรอง' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expectNoRawKeyText(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function workspaceIdOf(page: Page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}'
    const parsed = JSON.parse(raw) as { workspaces?: { id: string }[] }
    return parsed.workspaces?.[0]?.id ?? ''
  })
}

for (const size of SIZES) {
  test(`Settings, Workspace management, API keys and Training data render in Thai with no overflow at ${size.name} @regression`, async ({ team }) => {
    const page = await team.as('owner')
    await page.setViewportSize({ width: size.width, height: size.height })
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'thai-key', name: 'SIEM export', expiresAt: daysFromNow(5) }),
    ])
    await mockTraining(page, team.workspaceId)

    // The team fixture writes the workspace to localStorage; the page must see it before we read its id.
    await page.goto(`/${team.workspaceId}/policies`)
    await switchLanguage(page, 'th')

    const phone = size.width < 500
    await settingsInThai(page, phone)
    await workspaceManagementInThai(page, team.workspaceId, phone)
    await apiKeysInThai(page, team.workspaceId)
    await trainingDataInThai(page, team.workspaceId)
  })
}
