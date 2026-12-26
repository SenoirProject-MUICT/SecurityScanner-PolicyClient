import { expect, test } from '../support/fixtures'
import { cropFrame, openAccount, pickInWindow, pictureWindow, png, rowAvatar, saveButton, setMockFailure, zoomSlider } from '../support/profile-picture'
import { setMockDelay, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

test.describe('Saving a profile picture', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install()
    await openAccount(page)
    await pickInWindow(page, await png(page))
    await expect(cropFrame(page)).toBeVisible()
  })

  test('stays open with progress until the picture is saved @regression', async ({ page }) => {
    await setMockDelay(page, 'avatar-upload', 3000)
    await setMockDelay(page, 'avatar-processing', 3000)
    await saveButton(page).click()
    const window = pictureWindow(page)

    await expect(window.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expect(window.getByRole('button', { name: 'Close' })).toBeDisabled()
    await expect(zoomSlider(page)).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(window).toBeVisible()
    // The percentage moving shows the upload has started; only then is the clock moved on.
    await expect(window.getByText(/^Sending your picture… [1-9]\d%$/)).toBeVisible()
    await expect(window.getByRole('progressbar', { name: 'Upload progress' })).toBeVisible()

    await page.clock.runFor(2000)
    await expect(window.getByText('Getting your picture ready…')).toBeVisible()
    await expect(window.getByRole('button', { name: 'Cancel' })).toBeDisabled()

    await page.clock.runFor(5000)
    await expect(window).toBeHidden()
    await expect(toast(page, 'Photo updated')).toBeVisible()
    await expect(rowAvatar(page).locator('img')).toHaveCount(1)
  })

  test('says the connection is slow and Cancel keeps the crop @regression', async ({ page }) => {
    await setMockDelay(page, 'avatar-upload', 60_000)
    await zoomSlider(page).fill('1.5')
    await saveButton(page).click()
    const window = pictureWindow(page)
    await expect(window.getByText(/^Sending your picture… [1-9]\d*%$/)).toBeVisible()

    await page.clock.fastForward(8500)
    await expect(window.getByText(/^Slow connection\. Still sending… [1-9]\d*%$/)).toBeVisible()
    await window.getByRole('button', { name: 'Cancel' }).click()

    await expect(window.getByText(/still sending/i)).toHaveCount(0)
    await expect(saveButton(page)).toBeEnabled()
    await expect(zoomSlider(page)).toHaveAttribute('aria-valuetext', '150%')
    await page.clock.fastForward(60_000)
    await expect(rowAvatar(page).locator('img')).toHaveCount(0)
  })

  const failures = [
    { title: 'a lost connection', value: 'offline', message: 'Couldn’t save your picture. Check your connection and try again.' },
    { title: 'a busy server', value: 'busy', message: 'Zentra is busy with other pictures. Try again in a moment.' },
    { title: 'a second change too soon', value: 'too-soon', message: 'Another picture of yours is still being saved. Try again in a moment.' },
  ]
  for (const { title, value, message } of failures) {
    test(`keeps the crop after ${title} and saves on Try again @regression`, async ({ page }) => {
      await setMockFailure(page, 'avatar-upload', value)
      await zoomSlider(page).fill('1.5')
      await saveButton(page).click()
      await page.clock.runFor(2000)
      const window = pictureWindow(page)

      await expect(window.getByRole('alert')).toHaveText(message)
      await expect(zoomSlider(page)).toHaveAttribute('aria-valuetext', '150%')
      await expect(rowAvatar(page).locator('img')).toHaveCount(0)

      await setMockFailure(page, 'avatar-upload', null)
      await window.getByRole('button', { name: 'Try again' }).click()
      await page.clock.runFor(2000)

      await expect(toast(page, 'Photo updated')).toBeVisible()
      await expect(window).toBeHidden()
      await expect(rowAvatar(page).locator('img')).toHaveCount(1)
    })
  }
})
