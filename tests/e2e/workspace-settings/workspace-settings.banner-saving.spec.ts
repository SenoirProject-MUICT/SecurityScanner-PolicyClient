import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../support/fixtures'
import { setMockFailure } from '../support/profile-picture'
import { bannerPreview, bannerWindow, openGeneral, pickBanner, picture, saveBanner, storedBanner, wideFrame, zoom } from '../support/banner-picture'
import { setMockDelay, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

test.describe('Saving a workspace banner', () => {
  let workspaceId: string
  test.beforeEach(async ({ page }) => {
    ({ workspaceId } = await openGeneral(page))
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
  })

  test('stays open with progress until the banner is saved @regression', async ({ page }) => {
    await setMockDelay(page, 'banner-upload', 3000)
    await setMockDelay(page, 'banner-processing', 3000)
    await saveBanner(page).click()
    const window = bannerWindow(page)

    await expect(window.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expect(window.getByRole('button', { name: 'Close' })).toBeDisabled()
    await expect(zoom(page)).toBeDisabled()
    await expect(window.getByRole('progressbar', { name: 'Upload progress' })).toBeVisible()
    await expect(window.getByText('Getting your picture ready…')).toBeVisible()
    await expect(window).toBeHidden()
    await expect(toast(page, 'Banner updated')).toBeVisible()
  })

  test('Cancel stops the upload and keeps the crop @regression', async ({ page }) => {
    await setMockDelay(page, 'banner-upload', 60_000)
    await zoom(page).fill('1.5')
    await saveBanner(page).click()
    const window = bannerWindow(page)
    await expect(window.getByRole('progressbar', { name: 'Upload progress' })).toBeVisible()
    await window.getByRole('button', { name: 'Cancel' }).click()

    await expect(window.getByRole('progressbar')).toHaveCount(0)
    await expect(saveBanner(page)).toBeEnabled()
    await expect(zoom(page)).toHaveAttribute('aria-valuetext', '150%')
    expect((await storedBanner(page, workspaceId)).bannerUrl).toBeNull()
  })

  const failures = [
    { title: 'a lost connection', value: 'offline', message: 'Couldn’t save your picture. Check your connection and try again.' },
    { title: 'a busy server', value: 'busy', message: 'Zentra is busy with other pictures. Try again in a moment.' },
    { title: 'another upload still running', value: 'too-soon', message: 'Another picture of yours is still being saved. Try again in a moment.' },
  ]
  for (const failure of failures) {
    test(`after ${failure.title} the crop is kept and Try again saves it @regression`, async ({ page }) => {
      await zoom(page).fill('1.5')
      await setMockFailure(page, 'banner-upload', failure.value)
      await saveBanner(page).click()
      await expect(bannerWindow(page).getByRole('alert')).toHaveText(failure.message)
      await expect(zoom(page)).toHaveAttribute('aria-valuetext', '150%')

      await setMockFailure(page, 'banner-upload', null)
      await bannerWindow(page).getByRole('button', { name: 'Try again' }).click()
      await expect(bannerWindow(page)).toBeHidden()
      await expect(bannerPreview(page).locator('img.picture')).toBeVisible()
    })
  }

  test('the crop step has no accessibility violations @a11y', async ({ page }) => {
    // Only the window's own entrance: the sidebar behind has a pulse that never ends.
    await bannerWindow(page).evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)))
    const results = await new AxeBuilder({ page }).include('.pic-window').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(results.violations).toEqual([])
  })
})

test('with less motion the window appears without sliding @a11y', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openGeneral(page)
  await pickBanner(page, await picture(page))
  await expect(wideFrame(page)).toBeVisible()
  await expect(bannerWindow(page)).toHaveCSS('animation-name', 'none')
})
