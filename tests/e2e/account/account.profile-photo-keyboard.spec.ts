import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../support/fixtures'
import { chooseThrough, cropFrame, isBlue, isRed, openAccount, photoButton, pickInWindow, pictureWindow, png, rowAvatar, saveButton, savedPicture, zoomSlider } from '../support/profile-picture'
import { settleLayout, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

test.describe('Cropping a picture with the keyboard', () => {
  test.beforeEach(async ({ page }) => { await openAccount(page) })

  test('uploads, moves and saves a picture without a mouse @a11y', async ({ page }) => {
    const file = await png(page, 800, 400)
    await photoButton(page).focus()
    await page.keyboard.press('Enter')
    const browse = pictureWindow(page).getByRole('button', { name: 'Browse files' })
    await expect(browse).toBeFocused()
    const chooser = page.waitForEvent('filechooser')
    await page.keyboard.press('Enter')
    await (await chooser).setFiles(file)

    await expect(cropFrame(page)).toBeFocused()
    // Moving the picture right shows more of its red left half.
    for (let press = 0; press < 30; press += 1) await page.keyboard.press('ArrowRight')
    await expect(pictureWindow(page).getByRole('status')).toHaveText('Moved right')
    // Tab goes on to the slider, the buttons and Save. "Zoom out" is off at the smallest size.
    await page.keyboard.press('Tab')
    await expect(zoomSlider(page)).toBeFocused()
    for (const name of ['Zoom in', 'Turn a quarter', 'Reset', 'Choose another', 'Cancel', 'Save photo']) {
      await page.keyboard.press('Tab')
      await expect(pictureWindow(page).getByRole('button', { name, exact: true })).toBeFocused()
    }
    await page.keyboard.press('Enter')

    await expect(toast(page, 'Photo updated')).toBeVisible()
    const saved = await savedPicture(page, [[0.1, 0.5], [0.9, 0.5]])
    expect(saved.pixels.map(isRed)).toEqual([true, true])
    await expect(photoButton(page)).toBeFocused()
  })

  test('zooms, turns and resets with keys and says each change @a11y', async ({ page }) => {
    await pickInWindow(page, await png(page, 800, 800))
    // The keys belong to the crop frame, which takes the focus once the picture is on screen.
    await expect(cropFrame(page)).toBeFocused()
    const spoken = pictureWindow(page).getByRole('status')
    await expect(zoomSlider(page)).toHaveAttribute('aria-valuetext', '100%')

    await page.keyboard.press('+')
    await expect(spoken).toHaveText('Zoom 110%')
    await expect(zoomSlider(page)).toHaveAttribute('aria-valuetext', '110%')
    await page.keyboard.press('-')
    await expect(spoken).toHaveText('Zoom 100%')
    await page.keyboard.press('r')
    await expect(spoken).toHaveText('Turned 90 degrees')
    await page.keyboard.press('0')
    await expect(spoken).toHaveText('Reset')

    await page.keyboard.press('r')
    await saveButton(page).click()
    // Left red, right blue, turned a quarter clockwise: red on top.
    const saved = await savedPicture(page, [[0.5, 0.1], [0.5, 0.9]])
    expect([isRed(saved.pixels[0]), isBlue(saved.pixels[1])]).toEqual([true, true])
  })

  const changes: { name: string; make: (page: import('@playwright/test').Page) => Promise<void> }[] = [
    { name: 'moved', make: async (page) => { await page.keyboard.press('ArrowLeft') } },
    { name: 'zoomed', make: async (page) => { await pictureWindow(page).getByRole('button', { name: 'Zoom in' }).click() } },
    { name: 'turned', make: async (page) => { await pictureWindow(page).getByRole('button', { name: 'Turn a quarter' }).click() } },
  ]
  for (const { name, make } of changes) {
    test(`asks before throwing away a ${name} picture @regression`, async ({ page }) => {
      await pickInWindow(page, await png(page, 1200, 800))
      await expect(cropFrame(page)).toBeFocused()
      await make(page)
      const question = page.getByRole('alertdialog', { name: 'Discard this picture?' })

      await page.keyboard.press('Escape')
      await expect(question).toHaveAccessibleDescription('Your crop hasn’t been saved and will be lost.')
      await question.getByRole('button', { name: 'Keep editing' }).click()
      await expect(cropFrame(page)).toBeVisible()

      await pictureWindow(page).getByRole('button', { name: 'Cancel' }).click()
      await question.getByRole('button', { name: 'Discard' }).click()
      await expect(pictureWindow(page)).toBeHidden()
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
      await expect(rowAvatar(page).locator('img')).toHaveCount(0)
      await expect(photoButton(page)).toBeFocused()
    })
  }

  test('opens without moving for people who ask for less motion @a11y', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await photoButton(page).click()

    await expect(pictureWindow(page)).toHaveCSS('animation-name', 'none')
  })

  test('has no accessibility violations when choosing and when cropping @a11y', async ({ page }) => {
    const violations = async () => (await new AxeBuilder({ page }).include('[data-slot="dialog-content"].pic-window').analyze()).violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target).join(', ')}`)
    await photoButton(page).click()
    await expect(pictureWindow(page).getByRole('button', { name: 'Browse files' })).toBeFocused()
    await settleLayout(page)
    expect(await violations()).toEqual([])

    await chooseThrough(page, pictureWindow(page).getByRole('button', { name: 'Browse files' }), await png(page))
    await expect(cropFrame(page)).toBeFocused()
    await settleLayout(page)
    expect(await violations()).toEqual([])
  })

  test('closes without asking when nothing was changed @regression', async ({ page }) => {
    await pickInWindow(page, await png(page))
    await expect(cropFrame(page)).toBeFocused()

    await page.keyboard.press('Escape')

    await expect(pictureWindow(page)).toBeHidden()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(photoButton(page)).toBeFocused()
  })
})
