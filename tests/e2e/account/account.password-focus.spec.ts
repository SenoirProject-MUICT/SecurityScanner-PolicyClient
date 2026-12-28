import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'The password form focus is checked against the mock client.')

const trigger = (page: Page) => page.getByRole('button', { name: 'Change password' })
const current = (page: Page) => page.getByLabel('Current password', { exact: true })
const next = (page: Page) => page.getByLabel('New password', { exact: true })

/**
 * Holds requestAnimationFrame callbacks until the test releases them, the way a slow computer
 * runs the first frame late. Only the frames the app asks for after holdFrames() are held;
 * Playwright's own waiting runs outside the page's main world.
 */
async function installFrameDelay(page: Page) {
  await page.addInitScript(() => {
    const nativeRequest = window.requestAnimationFrame.bind(window)
    const nativeCancel = window.cancelAnimationFrame.bind(window)
    const held = new Map<number, FrameRequestCallback>()
    let nextId = 1_000_000_000
    let holding = false
    const control = window as unknown as {
      holdFrames?: () => void
      releaseFrames?: () => Promise<void>
    }
    control.holdFrames = () => { holding = true }
    control.releaseFrames = () => new Promise<void>((resolve) => {
      holding = false
      const callbacks = [...held.values()]
      held.clear()
      nativeRequest((time) => {
        for (const callback of callbacks) callback(time)
        resolve()
      })
    })
    window.requestAnimationFrame = (callback) => {
      if (!holding) return nativeRequest(callback)
      const id = nextId++
      held.set(id, callback)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      if (held.delete(id)) return
      nativeCancel(id)
    }
  })
}

const holdFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { holdFrames: () => void }).holdFrames())

const releaseFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { releaseFrames: () => Promise<void> }).releaseFrames())

test.describe('Account password focus', () => {
  test('keeps the text in New password when the first frame comes late @regression', async ({ page }) => {
    await installFrameDelay(page)
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(trigger(page)).toBeVisible()

    await holdFrames(page)
    await trigger(page).click()
    await expect(next(page)).toBeVisible()

    // The person goes to New password at once and the delayed first frame runs before typing.
    await next(page).focus()
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    await releaseFrames(page)
    await page.keyboard.type('new-password-1')

    await expect(next(page)).toHaveValue('new-password-1')
    await expect(current(page)).toHaveValue('')
    await expect(next(page)).toBeFocused()
  })

  test('puts focus in Current password when opened with a mouse or the keyboard and returns it on close @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(trigger(page)).toBeVisible()

    await trigger(page).click()
    await expect(current(page)).toBeFocused()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(current(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()

    await trigger(page).focus()
    await page.keyboard.press('Enter')
    await expect(current(page)).toBeFocused()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(current(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
  })

  test('puts focus in Current password with reduced motion and returns it on close @a11y', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(trigger(page)).toBeVisible()

    await trigger(page).click()
    await expect(current(page)).toBeFocused()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(current(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
  })

  test('puts focus in Current password when opened with touch and returns it on close @a11y', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    try {
      await openMockWorkspace(page, { path: '?settings=account', shell: false })
      await expect(trigger(page)).toBeVisible()

      await trigger(page).tap()
      await expect(current(page)).toBeFocused()
      await page.getByRole('button', { name: 'Cancel', exact: true }).tap()
      await expect(current(page)).toBeHidden()
      await expect(trigger(page)).toBeFocused()
    } finally {
      await context.close()
    }
  })
})
