import { expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

/** A 1×1 PNG, the smallest valid image the avatar upload accepts. */
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

export const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })

/**
 * Signs in through the login form so the mock remembers a password verifier for this tab,
 * then lands back on the Account section of Settings (the mock accepts any current password without one).
 */
export async function openMockAccountWithStoredPassword(page: Page, password: string) {
  const workspaceId = `mock-workspace-${randomUUID().slice(0, 8)}`
  const user = { id: 'mock-demo-user', name: 'Alex Morgan', email: 'alex@zentra.demo' }
  const now = new Date().toISOString()
  await page.addInitScript(({ workspaceId, user, now }) => {
    localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify({
      workspaces: [{ id: workspaceId, name: 'E2E workspace', createdAt: now }],
      members: [{ id: 'membership-admin', workspaceId, userId: user.id, email: user.email, name: user.name, role: 'owner', status: 'active', isDefault: true, createdAt: now }],
      joinCodes: [],
    }))
    localStorage.setItem('policy-desk.policies.v2', '[]')
  }, { workspaceId, user, now })
  // A protected route sends a signed-out visitor to the login form with this page as the return target.
  await page.goto(`/${workspaceId}?settings=account`)
  await page.getByLabel('Email address').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`), { timeout: 30_000 })
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible({ timeout: 60_000 })
  return workspaceId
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
