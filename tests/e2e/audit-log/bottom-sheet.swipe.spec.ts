import type { CDPSession } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { filtersButton, filterSheet, openAuditLog } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'Sheet gestures are handled by the client.')
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

async function swipe(touch: CDPSession, x: number, y: number, distance: number, duration: number, beforeRelease?: () => Promise<void>) {
  const timestamp = Date.now() / 1000
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', delta: number, elapsed: number) =>
    touch.send('Input.dispatchTouchEvent', {
      type,
      timestamp: timestamp + elapsed / 1000,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + delta }],
    })
  await send('touchStart', 0, 0)
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    await send('touchMove', distance * fraction, duration * fraction)
  }
  await beforeRelease?.()
  await send('touchEnd', distance, duration + 10)
}

test('preserves inner scrolling and dismisses by distance or fling from the grab handle @mobile', async ({ page }) => {
  await openAuditLog(page)
  const touch = await page.context().newCDPSession(page)
  const sheet = filterSheet(page)
  const handle = sheet.locator('[data-slot="sheet-grab-handle"]')
  const bottom = async () => {
    const { y, height } = (await sheet.boundingBox())!
    return Math.round(y + height)
  }
  const open = async () => {
    await filtersButton(page).click()
    await expect(handle).toBeVisible()
    await expect(handle).toHaveAttribute('aria-hidden', 'true')
    await expect.poll(bottom).toBe(844)
  }
  const dragHandle = async (distance: number, duration: number, beforeRelease?: () => Promise<void>) => {
    const { x, y, width, height } = (await handle.boundingBox())!
    await swipe(touch, x + width / 2, y + height / 2, distance, duration, beforeRelease)
  }

  await open()
  await dragHandle(24, 180, async () => {
    await expect.poll(bottom).toBeGreaterThan(860)
  })
  await expect.poll(bottom).toBe(844)

  const body = sheet.locator('.audit-sheet-body')
  await body.evaluate((element) => { element.scrollTop = 100 })
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const scrolled = await body.evaluate((element) => element.scrollTop)
  const { x, y, width } = (await body.boundingBox())!
  await swipe(touch, x + width - 24, y + 40, 60, 180)
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeLessThan(scrolled)
  await expect(sheet).toBeVisible()

  await dragHandle(Math.ceil((await sheet.boundingBox())!.height * 0.3), 900)
  await expect(sheet).toBeHidden()

  await open()
  await dragHandle(48, 60)
  await expect(sheet).toBeHidden()

  await open()
  await sheet.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(sheet).toBeHidden()

  await open()
  await page.touchscreen.tap(195, 12)
  await expect(sheet).toBeHidden()
})
