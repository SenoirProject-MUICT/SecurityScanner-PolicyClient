import type { CDPSession, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { chooseThrough, cropFrame, photoButton, pictureWindow, png, saveButton, savedPicture, zoomSlider, isRed } from '../support/profile-picture'
import { settleLayout, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')
test.use({ hasTouch: true })

type Finger = { x: number; y: number }

/** Real touch input, one or two fingers, from where they start to where they end. */
async function swipe(session: CDPSession, from: Finger[], to: Finger[]) {
  const at = (step: number) => from.map((start, id) => ({ id, x: start.x + (to[id].x - start.x) * step, y: start.y + (to[id].y - start.y) * step }))
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let step = 1; step <= 8; step += 1) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step / 8) })
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function openSheet(page: Page, theme: 'light' | 'dark') {
  await openMockWorkspace(page, { path: '?settings=account', shell: false, theme })
  await settleLayout(page)
  // Twice as wide as tall: the square frame can hold exactly one coloured half.
  await chooseThrough(page, photoButton(page), await png(page, 1600, 800))
  await expect(cropFrame(page)).toBeVisible()
  await settleLayout(page)
}

test.describe('Cropping a profile picture on a phone', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`is a bottom sheet with large controls and no sideways scroll, in ${theme} @mobile`, async ({ page }) => {
      await openSheet(page, theme)
      const sheet = pictureWindow(page)

      const box = (await sheet.boundingBox())!
      const view = page.viewportSize()!
      expect(Math.round(box.y + box.height)).toBe(view.height)
      expect(Math.round(box.width)).toBe(view.width)
      for (const name of ['Close', 'Zoom out', 'Zoom in', 'Turn a quarter', 'Save photo', 'Choose another']) {
        const control = (await sheet.getByRole('button', { name, exact: true }).boundingBox())!
        expect(Math.min(control.width, control.height), name).toBeGreaterThanOrEqual(44)
      }
      expect((await zoomSlider(page).boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await expect(sheet.getByText('How teammates see you in Members')).toBeVisible()
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      expect(await page.locator('html').evaluate((root) => root.classList.contains('dark'))).toBe(theme === 'dark')
    })
  }

  test('moves with one finger and zooms with two, and the sheet stays put @mobile', async ({ page }) => {
    await openSheet(page, 'light')
    const session = await page.context().newCDPSession(page)
    const frame = (await cropFrame(page).boundingBox())!
    const middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }
    const sheetBefore = (await pictureWindow(page).boundingBox())!

    await swipe(session, [{ x: middle.x - 30, y: middle.y }, { x: middle.x + 30, y: middle.y }], [{ x: middle.x - 60, y: middle.y }, { x: middle.x + 60, y: middle.y }])
    await expect(zoomSlider(page)).not.toHaveAttribute('aria-valuetext', '100%')

    await zoomSlider(page).fill('1')
    // Dragging right, far past the edge, leaves only the red left half in the frame.
    await swipe(session, [{ x: frame.x + 10, y: middle.y }], [{ x: frame.x + frame.width - 5, y: middle.y }])
    await swipe(session, [{ x: frame.x + 10, y: middle.y }], [{ x: frame.x + frame.width - 5, y: middle.y }])
    // A long pull downwards inside the picture is a move, not a swipe that closes the sheet.
    await swipe(session, [{ x: middle.x, y: frame.y + 10 }], [{ x: middle.x, y: frame.y + frame.height - 5 }])
    await expect(pictureWindow(page)).toBeVisible()
    expect(await pictureWindow(page).boundingBox()).toEqual(sheetBefore)

    await saveButton(page).click()
    await expect(toast(page, 'Photo updated')).toBeVisible()
    const saved = await savedPicture(page, [[0.1, 0.5], [0.9, 0.5]])
    expect(saved.pixels.map(isRed)).toEqual([true, true])
  })

  test('closes from the handle and the cross, asking first after a change @mobile', async ({ page }) => {
    await openSheet(page, 'light')

    await pictureWindow(page).getByRole('button', { name: 'Zoom in' }).click()
    const question = page.getByRole('alertdialog', { name: 'Discard this picture?' })
    // The handle is decoration to screen readers, so it has no role to find it by.
    const handle = (await pictureWindow(page).locator('.shell-sheet-grab').boundingBox())!
    const grip = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
    const sheetHeight = (await pictureWindow(page).boundingBox())!.height
    await swipe(await page.context().newCDPSession(page), [grip], [{ x: grip.x, y: grip.y + sheetHeight * 0.3 }])
    await question.getByRole('button', { name: 'Keep editing' }).click()

    await pictureWindow(page).getByRole('button', { name: 'Close' }).click()
    await question.getByRole('button', { name: 'Discard' }).click()

    await expect(pictureWindow(page)).toBeHidden()
    await expect(photoButton(page)).toBeFocused()
  })
})
