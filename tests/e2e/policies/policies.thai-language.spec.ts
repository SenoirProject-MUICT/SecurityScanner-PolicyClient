import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { switchLanguage } from '../support/help'
import { seedOverview, waitForLoaded, WORKSPACE_ID } from '../support/overview'
import { buildMockSeed, MOCK_KEYS } from '../support/seed-mock'

test.skip(({ mode }) => mode !== 'mock', 'Thai text comes from the client locale files in the mock client.')

const SIZES = [
  { name: 'desktop 1440', width: 1440, height: 900 },
  { name: 'phone 390', width: 390, height: 844 },
] as const

async function overviewInThai(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await seedOverview(page)
  await switchLanguage(page, 'th')

  await expect(page.getByRole('heading', { level: 1, name: /^สวัสดีตอน(เช้า|บ่าย|เย็น)/ })).toBeVisible()
  await waitForLoaded(page)
  await expect(page.locator('.ov-needs h2')).toContainText(/ต้องดำเนินการ|น่ารู้/)
  await expect(page.locator('.ov-scans h2')).toContainText('การสแกน')
  // Pure helpers called while rendering must follow the language switch too.
  const changeItems = page.locator('.ov-ch li')
  await expect(changeItems.first()).toContainText('ปิดการตรวจสอบความเชื่อถือสำหรับ')
  await expect(changeItems.first().locator('small')).toContainText(/เมื่อวาน|วันนี้/)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function policiesInThai(page: Page) {
  await page.goto(`/${WORKSPACE_ID}/policies`)
  await switchLanguage(page, 'th')

  await expect(page.getByRole('heading', { level: 1, name: 'นโยบาย', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'ค้นหานโยบาย' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'ตัวกรอง', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'นโยบายใหม่', exact: true })).toBeVisible()
  await expect(page.locator('.policy-entry-date').first()).toContainText('แก้ไข')
  const firstEntry = page.locator('.policy-entry').first()
  await expect(firstEntry.locator('.policy-entry-status, .policy-entry-state').first()).toContainText(/รอการอนุมัติ|เปิด|ปิด/)
  await expect(firstEntry.locator('.policy-entry-author-role').first()).toContainText(/ผู้ดูแลความปลอดภัย|เจ้าของ|ผู้รีวิว/)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

for (const size of SIZES) {
  test(`Overview and Policies render in Thai with no overflow at ${size.name} @regression`, async ({ page }) => {
    await overviewInThai(page, size.width, size.height)
    await policiesInThai(page)
  })
}

test('a Thai author-role search still matches after switching language @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const seed = buildMockSeed('rich')
  const policies = JSON.parse(seed.storage[MOCK_KEYS.policies]!) as Array<Record<string, unknown>>
  policies[0] = { ...policies[0], createdBy: 'Riley Reviewer', createdByRole: 'reviewer' }
  const policyName = String(policies[0].name)
  await seedOverview(page, { storage: { [MOCK_KEYS.policies]: JSON.stringify(policies) } })
  await page.goto(`/${WORKSPACE_ID}/policies`)
  await expect(page.getByRole('heading', { level: 1, name: 'Policies', exact: true })).toBeVisible()

  await page.getByRole('textbox', { name: 'Search policies' }).fill('ผู้รีวิว')
  await expect(page.locator('.policy-entry')).toHaveCount(0)

  await switchLanguage(page, 'th')
  await expect(page.getByRole('heading', { level: 1, name: 'นโยบาย', exact: true })).toBeVisible()
  await expect(page.locator('.policy-entry').filter({ hasText: policyName })).toBeVisible()
})

test('Policy Assistant builds a Thai draft from a Thai starter and free-form input @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedOverview(page)
  await page.goto(`/${WORKSPACE_ID}/assistant`)
  await switchLanguage(page, 'th')

  await page.getByRole('button', { name: 'วิธีจัดการข้อมูลลูกค้าอย่างปลอดภัย' }).click()
  await page.getByRole('button', { name: 'สร้างฉบับร่างนโยบาย' }).click()
  await expect(page.getByLabel('ชื่อนโยบาย', { exact: true })).toHaveValue('นโยบายการจัดการข้อมูลลูกค้า')
  await expect(page.locator('.generated-card textarea')).toHaveValue(/นโยบายนี้กำหนดแนวทางที่สอดคล้องกันสำหรับ/)

  await page.getByLabel('อธิบายนโยบายที่คุณต้องการ', { exact: true }).fill('ช่วยร่างนโยบายสำหรับการตรวจสอบสิทธิ์การเข้าถึงระบบ')
  await page.getByRole('button', { name: 'สร้างฉบับร่างนโยบาย' }).click()
  await expect(page.getByLabel('ชื่อนโยบาย', { exact: true })).toHaveValue(/^นโยบาย/)
  await expect(page.locator('.generated-card textarea')).toHaveValue(/นโยบายนี้กำหนดแนวทางที่สอดคล้องกันสำหรับ/)
})
