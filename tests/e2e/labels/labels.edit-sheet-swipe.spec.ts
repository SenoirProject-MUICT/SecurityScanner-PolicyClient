import { expect, test } from '../support/fixtures'
import { editButton, labelRow, nameField, openLabels } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'Sheet gestures are handled by the client.')
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

test('a label edit sheet with unsaved work has no swipe handle and ignores a downward flick @mobile @regression', async ({ page }) => {
  await openLabels(page)
  await labelRow(page, 'Security').tap()
  await editButton(page).tap()
  const sheet = page.getByRole('dialog')
  await expect(nameField(page)).toBeVisible()
  await nameField(page).fill('Security draft')
  await expect(sheet.locator('[data-slot="sheet-grab-handle"]')).toHaveCount(0)

  const touch = await page.context().newCDPSession(page)
  const { x, y, width } = (await sheet.getByRole('heading').first().boundingBox())!
  const point = (type: 'touchStart' | 'touchMove' | 'touchEnd', delta: number, elapsed: number) =>
    touch.send('Input.dispatchTouchEvent', { type, timestamp: Date.now() / 1000 + elapsed / 1000, touchPoints: type === 'touchEnd' ? [] : [{ x: x + width / 2, y: y + delta }] })
  await point('touchStart', 0, 0)
  for (const f of [0.25, 0.5, 0.75, 1]) await point('touchMove', 400 * f, 120 * f)
  await point('touchEnd', 400, 140)

  await expect(sheet).toBeVisible()
  await expect(nameField(page)).toHaveValue('Security draft')
})
