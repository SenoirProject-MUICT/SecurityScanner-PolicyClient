import { expect, test } from '../support/fixtures'
import { seedPlatform } from '../support/platform'
import { mockTraining } from './support'

test('Thai date filtering sends both selected days from the phone sheet @mobile @a11y @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Uses mock training samples and languages.')
  const page = await team.as('owner')
  await page.setViewportSize({ width: 390, height: 844 })
  await seedPlatform(page, { flags: { thaiLanguage: true } })
  await page.route('**/api/v1/me/preferences', (route) => route.fulfill({
    json: { checksLabel: 'pipeline', language: 'th', effectiveLanguage: 'th' },
    headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*' },
  }))
  await mockTraining(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/training-data`)
  await expect(page.locator('html')).toHaveAttribute('lang', 'th')
  await page.clock.setFixedTime(new Date('2026-12-26T08:00:00Z'))

  await page.getByRole('button', { name: 'ตัวกรอง', exact: true }).click()
  const filters = page.getByRole('dialog', { name: 'ตัวกรอง' })
  await filters.getByRole('button', { name: 'เลือกวันที่เริ่มต้นและสิ้นสุด' }).click()
  const picker = page.getByRole('dialog', { name: 'เลือกวันที่' })
  const calendar = picker.getByRole('grid', { name: /ธันวาคม/ })
  await expect(calendar).toBeVisible()
  await calendar.getByRole('button', { name: /24 ธันวาคม/ }).click()
  await calendar.getByRole('button', { name: /26 ธันวาคม/ }).click()
  await picker.getByRole('button', { name: 'เสร็จสิ้น' }).click()
  const request = page.waitForRequest((next) => {
    const url = new URL(next.url())
    return url.pathname.endsWith('/training-samples')
      && url.searchParams.get('from_date') === '2026-12-24'
      && url.searchParams.get('to_date') === '2026-12-26'
  })
  await filters.getByRole('button', { name: 'ใช้ตัวกรอง' }).click()
  await expect(filters).toBeHidden()
  await request
})
