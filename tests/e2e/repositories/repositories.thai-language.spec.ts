import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { switchLanguage } from '../support/help'

test.skip(({ mode }) => mode !== 'mock', 'Thai text comes from the client locale files in the mock client.')

const SIZES = [
  { name: 'desktop 1440', width: 1440, height: 900 },
  { name: 'phone 390', width: 390, height: 844 },
] as const

async function connectRepositories(page: Page) {
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
}

async function repositoriesInThai(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
  await expect(page.getByRole('searchbox', { name: 'กรอง Repository' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'ต้องดูแล', exact: true })).toBeVisible()
  await expect(page.getByText('เรียงตาม')).toBeVisible()
  await expect(page.getByRole('button', { name: /เพิ่ม Repository/ })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

async function securityReviewsInThai(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'การตรวจสอบความปลอดภัย' })).toBeVisible()
  await expect(page.getByRole('tab', { name: /มอบหมายให้ฉัน/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^ตัวกรอง/ })).toBeVisible()
  await expect(page.getByRole('list', { name: 'การตรวจสอบความปลอดภัย' })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
}

for (const size of SIZES) {
  test(`Repositories and Security reviews render in Thai with no overflow at ${size.name} @regression`, async ({ team }) => {
    const page = await team.as('owner')
    await page.setViewportSize({ width: size.width, height: size.height })
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await connectRepositories(page)
    await switchLanguage(page, 'th')
    await repositoriesInThai(page)

    await page.goto(`/${team.workspaceId}/security-reviews`)
    await switchLanguage(page, 'th')
    await securityReviewsInThai(page)
  })
}
