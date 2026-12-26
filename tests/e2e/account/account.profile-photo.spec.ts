import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { PRIVATE_NOTE, asPhonePhoto, chooseThrough, dragFiles, isBlue, isRed, makePicture, openAccount, photoButton, pickInWindow, pictureWindow, png, profileRegion, rowAvatar, saveButton, savedPicture, cropFrame } from '../support/profile-picture'
import { toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

const sidebarAvatar = (page: Page) => page.locator('.shell-profile-trigger .ui-avatar')

test.describe('Account profile photo', () => {
  test.beforeEach(async ({ page }) => { await openAccount(page) })

  test('chooses, crops and saves a picture, shown in the row and the sidebar @smoke', async ({ page }) => {
    await expect(rowAvatar(page)).toContainText('AA')
    await photoButton(page).click()
    await expect(pictureWindow(page).getByText('PNG, JPEG or WebP, up to 10 MB.')).toBeVisible()
    await expect(pictureWindow(page).getByText('At least 192 × 192 pixels.')).toBeVisible()

    await chooseThrough(page, pictureWindow(page).getByRole('button', { name: 'Browse files' }), await png(page, 900, 600))

    await expect(cropFrame(page)).toBeFocused()
    for (const place of ['In Members', 'On a policy', 'In your settings']) await expect(pictureWindow(page).getByText(place)).toBeVisible()
    await saveButton(page).click()

    await expect(toast(page, 'Photo updated')).toBeVisible()
    await expect(pictureWindow(page)).toBeHidden()
    await expect(rowAvatar(page).locator('img')).toHaveAttribute('src', /^data:image\/jpeg/)
    await expect(sidebarAvatar(page).locator('img')).toHaveAttribute('src', /^data:image\/jpeg/)
    await expect(photoButton(page)).toHaveAccessibleName('Change photo')
    await expect(photoButton(page)).toBeFocused()
    await expect(profileRegion(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible()
  })

  test('sends at most twice the saved size and the middle of the picture @regression', async ({ page }) => {
    await pickInWindow(page, await png(page, 2000, 1500))
    await saveButton(page).click()

    const saved = await savedPicture(page, [[0.25, 0.5], [0.75, 0.5]])
    expect(saved).toMatchObject({ type: 'image/jpeg', width: 384, height: 384 })
    expect(saved.pixels.map((pixel) => [isRed(pixel), isBlue(pixel)])).toEqual([[true, false], [false, true]])
  })

  test('turns a sideways phone photo upright and drops where it was taken @regression', async ({ page }) => {
    // Stored 600 x 400 with "turn 90 degrees": upright it is 400 x 600 with red on top.
    const stored = await makePicture(page, { width: 600, height: 400, type: 'image/jpeg' })
    await pickInWindow(page, { name: 'IMG_0042.jpg', mimeType: 'image/jpeg', buffer: asPhonePhoto(stored, 6) })
    await saveButton(page).click()

    const saved = await savedPicture(page, [[0.5, 0.2], [0.5, 0.8], [0.2, 0.2], [0.8, 0.2]])
    expect(saved).toMatchObject({ width: 384, height: 384 })
    expect(saved.pixels.map(isRed)).toEqual([true, false, true, true])
    expect(isBlue(saved.pixels[1])).toBe(true)
    expect(saved.text).not.toContain(PRIVATE_NOTE)
    expect(saved.text).not.toContain('Exif')
  })

  test('keeps a see-through picture see-through and can put it on white @regression', async ({ page }) => {
    const logo = { name: 'logo.png', mimeType: 'image/png', buffer: await makePicture(page, { width: 400, height: 400, paint: 'logo' }) }
    await pickInWindow(page, logo)
    const background = pictureWindow(page).getByRole('group', { name: 'Behind the picture' })
    await expect(background.getByRole('button', { name: 'See-through' })).toHaveAttribute('aria-pressed', 'true')
    await expect(pictureWindow(page).getByText('Light', { exact: true })).toBeVisible()
    await expect(pictureWindow(page).getByText('Dark', { exact: true })).toBeVisible()
    await saveButton(page).click()
    await expect(toast(page, 'Photo updated')).toBeVisible()
    const clear = await savedPicture(page, [[0.05, 0.05]])
    expect(clear.type).toBe('image/png')
    expect(clear.pixels[0][3]).toBe(0)

    await pickInWindow(page, logo)
    await background.getByRole('button', { name: 'White' }).click()
    await saveButton(page).click()
    await expect(pictureWindow(page)).toBeHidden()
    const white = await savedPicture(page, [[0.05, 0.05]])
    expect(white.type).toBe('image/jpeg')
    expect(white.pixels[0].slice(0, 3).every((channel) => channel > 245)).toBe(true)
  })

  test('opens the crop at once for a picture dropped on the circle @regression', async ({ page }) => {
    const circle = profileRegion(page).locator('.settings-photo-avatar')
    const file = await png(page)

    await dragFiles(page, circle, 'dragenter', [file])
    await expect(profileRegion(page).getByText('Drop to start')).toBeVisible()
    await dragFiles(page, circle, 'drop', [file])

    await expect(cropFrame(page)).toBeVisible()
    await pictureWindow(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(pictureWindow(page)).toBeHidden()
    await expect(photoButton(page)).toBeFocused()
  })

  test('picks neither of two pictures dropped on the circle @regression', async ({ page }) => {
    const file = await png(page)

    await dragFiles(page, profileRegion(page).locator('.settings-photo-avatar'), 'drop', [file, { ...file, name: 'second.png' }])

    await expect(pictureWindow(page).getByRole('alert')).toHaveText('Drop one picture at a time.')
    await expect(cropFrame(page)).toHaveCount(0)
  })

  test('replacing the picture keeps the focus on the crop @regression', async ({ page }) => {
    await openAccount(page)
    await pickInWindow(page, await png(page))
    await expect(cropFrame(page)).toBeFocused()
    const zoom = pictureWindow(page).getByRole('slider', { name: 'Zoom' })
    // Focus is on the slider when the next picture arrives; its zoom starting over says it has.
    await zoom.fill('1.5')
    await zoom.focus()
    await dragFiles(page, pictureWindow(page), 'drop', [await png(page, 900, 900, 'second.png')])
    await expect(zoom).toHaveValue('1')
    await expect(cropFrame(page)).toBeFocused()

    await pictureWindow(page).getByRole('button', { name: 'Choose another' }).click()
    await chooseThrough(page, pictureWindow(page).getByRole('button', { name: 'Browse files' }), await png(page, 700, 700, 'third.png'))
    await expect(cropFrame(page)).toBeFocused()
  })

  test('takes a picture dropped or pasted in the window, one at a time @regression', async ({ page }) => {
    await photoButton(page).click()
    const window = pictureWindow(page)
    const file = await png(page)

    await dragFiles(page, window, 'dragenter', [file])
    await expect(window.getByRole('heading', { name: 'Drop it to start' })).toBeVisible()
    await dragFiles(page, window, 'drop', [file, { ...file, name: 'second.png' }])
    await expect(window.getByRole('alert')).toHaveText('Drop one picture at a time.')

    await dragFiles(page, window, 'drop', [file])
    await expect(cropFrame(page)).toBeVisible()

    await window.getByRole('button', { name: 'Choose another' }).click()
    await window.getByRole('button', { name: 'Back to your crop' }).click()
    await expect(cropFrame(page)).toBeVisible()

    await window.getByRole('button', { name: 'Choose another' }).click()
    await page.evaluate((base64) => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], 'pasted.png', { type: 'image/png' }))
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
    }, file.buffer.toString('base64'))
    await expect(cropFrame(page)).toBeVisible()
  })

  test('asks before removing the photo and keeps it when refused @smoke', async ({ page }) => {
    await pickInWindow(page, await png(page))
    await saveButton(page).click()
    await expect(rowAvatar(page).locator('img')).toBeVisible()
    const remove = profileRegion(page).getByRole('button', { name: 'Remove', exact: true })
    const question = page.getByRole('alertdialog', { name: 'Remove your photo?' })

    await remove.click()
    await expect(question).toHaveAccessibleDescription('Teammates will see your initials instead. To use it again, you need to upload it again.')
    await question.getByRole('button', { name: 'Keep photo' }).click()
    await expect(question).toBeHidden()
    await expect(rowAvatar(page).locator('img')).toBeVisible()
    await expect(remove).toBeFocused()

    await remove.click()
    await question.getByRole('button', { name: 'Remove photo' }).click()
    await expect(toast(page, 'Photo removed')).toBeVisible()
    await expect(rowAvatar(page).locator('img')).toHaveCount(0)
    await expect(rowAvatar(page)).toContainText('AA')
    await expect(sidebarAvatar(page).locator('img')).toHaveCount(0)
    await expect(remove).toHaveCount(0)
    await expect(photoButton(page)).toBeFocused()
  })
})
