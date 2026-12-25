import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Maintenance admin UI runs in the mock project.')
test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

for (const tag of ['@regression', '@regression @mobile']) {
  test(`Return time takes digits and one colon only; letters and a second colon are refused ${tag}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T08:30:00.000Z' } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const time = settingsDialog(page).getByRole('textbox', { name: 'Return time (local)' })
    await time.fill('')
    await time.pressSequentially('0a9:3ก0:')
    await expect(time).toHaveValue('09:30')
    await expect(time).toHaveAttribute('inputmode', 'numeric')
  })
}
