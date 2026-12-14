import type { Page } from '@playwright/test'

/** A 1×1 PNG, the smallest valid image the avatar upload accepts. */
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** The mock auth keeps changed passwords under their own key, keyed by user id. */
export const mockPasswordStorageKey = 'policy-desk.mock-auth-password.v1'

export const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })

export async function seedMockPassword(page: Page, userId: string, password: string) {
  await page.evaluate(({ key, id, value }) => {
    localStorage.setItem(key, JSON.stringify({ [id]: value }))
  }, { key: mockPasswordStorageKey, id: userId, value: password })
}

/** Holds a named mock request back, so a busy state can be inspected before it settles. */
export async function setMockDelay(page: Page, name: string, ms: number) {
  await page.evaluate(({ name, ms }) => sessionStorage.setItem(`mock-delay:${name}`, String(ms)), { name, ms })
}

/** Waits for route and collapsible transitions so layout boxes are measured at rest. */
export async function settleLayout(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'))
}

export async function pickPhoto(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Upload photo', exact: true }).click()
  await (await chooser).setFiles(file)
}
