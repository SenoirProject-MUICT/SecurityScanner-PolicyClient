import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Maintenance admin UI runs in the mock project.')
test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

test('Return time takes digits and one colon only; letters and a second colon are refused @regression', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
  await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T08:30:00.000Z' } })
  await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

  await settingsDialog(page).getByRole('button', { name: /Back around: Jan 22, 2027 · 15:30/ }).click()
  const picker = page.getByRole('dialog', { name: 'Choose date and time' })
  await expect(picker).toBeVisible()

  const time = picker.getByRole('textbox', { name: /Time/ })
  await time.fill('')
  await time.pressSequentially('0a9:3ก0:')
  await expect(time).toHaveValue('09:30')
  await expect(time).toHaveAttribute('inputmode', 'numeric')
})

test('Return time takes digits and one colon only inside the phone sheet @regression @mobile', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
  await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T08:30:00.000Z' } })
  await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

  await settingsDialog(page).getByRole('button', { name: /Back around: Jan 22, 2027 · 15:30/ }).click()
  const picker = page.getByRole('dialog', { name: 'Choose date and time' })
  await expect(picker).toBeVisible()

  const time = picker.getByRole('textbox', { name: /Time/ })
  await time.fill('')
  await time.pressSequentially('0a9:3ก0:')
  await expect(time).toHaveValue('09:30')
  await expect(time).toHaveAttribute('inputmode', 'numeric')
})
