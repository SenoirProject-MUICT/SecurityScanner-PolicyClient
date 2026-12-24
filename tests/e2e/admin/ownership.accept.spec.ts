import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Ownership offer acceptance is tested against mocked platform endpoints.')

const sampleOffer = {
  id: 'offer-42',
  fromName: 'Mali Srisuk',
  expiresAt: '2026-12-25T09:30:00Z',
}

test.describe('Administration: Recipient ownership offer', () => {
  test('shows banner, opens ownership-offer page on Review, and accepting reveals Administration @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, {
      isPlatformOwner: false,
      offer: sampleOffer,
    })
    await openMockWorkspace(page)

    const banner = page.getByRole('region', { name: 'Platform ownership request' })
    await expect(banner).toBeVisible()
    await expect(banner).toContainText('Mali Srisuk asked you to become the platform owner of this Zentra.')

    await banner.getByRole('button', { name: 'Review' }).click()
    await expect(page).toHaveURL(/settings=ownership-offer/)

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { level: 2, name: 'Become the platform owner?' })).toBeVisible()
    await expect(settingsTabs(page).getByRole('tab', { name: 'Platform owner' })).toBeVisible()

    await dialog.getByRole('button', { name: 'Accept and become owner' }).click()
    await expect.poll(() => calls.offerAccepts).toEqual(['offer-42'])
    await expect(settingsTabs(page)).toContainText('Administration')
    await expect(banner).toBeHidden()
  })

  test('declining removes the offer and returns to Account @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, {
      isPlatformOwner: false,
      offer: sampleOffer,
    })
    await openMockWorkspace(page, { path: '?settings=ownership-offer', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Decline' }).click()
    await expect.poll(() => calls.offerDeclines).toEqual(['offer-42'])
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
  })

  test('410 expired response shows This request has expired. @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      isPlatformOwner: false,
      offer: sampleOffer,
      acceptOffer: () => ({ status: 410, body: { detail: 'This ownership offer is no longer available.' } }),
    })
    await openMockWorkspace(page, { path: '?settings=ownership-offer', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Accept and become owner' }).click()
    await expect(dialog.getByRole('alert')).toContainText('This request has expired.')
  })
})
