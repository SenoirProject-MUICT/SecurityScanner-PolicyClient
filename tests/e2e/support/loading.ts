import type { Page } from '@playwright/test'
import { expect } from './fixtures'

const LOADING_WORKSPACE_ID = 'mock-workspace-loading'
const user = { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com', avatarUrl: null }

/**
 * Opens the app with the workspaces request held back, so the full-page loading screen stays on
 * screen long enough to observe. The mock client reads the per-tab delay from sessionStorage
 * (see src/libs/mock-delay.ts), and a signed-in user keeps the protected shell waiting on it.
 */
export async function openLoadingScreen(page: Page, { theme = 'light', holdMs = 15_000 }: { theme?: 'light' | 'dark'; holdMs?: number } = {}) {
  const now = new Date().toISOString()
  const workspaces = {
    workspaces: [{ id: LOADING_WORKSPACE_ID, name: 'E2E workspace', createdAt: now }],
    members: [{ id: 'membership-admin', workspaceId: LOADING_WORKSPACE_ID, userId: user.id, email: user.email, name: user.name, role: 'admin', status: 'active', isDefault: true, createdAt: now }],
    joinCodes: [],
  }
  await page.addInitScript((seed) => {
    if (sessionStorage.getItem('e2e-loading-seeded')) return
    localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify(seed.user))
    localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(seed.workspaces))
    localStorage.setItem('zentra-theme', seed.theme)
    sessionStorage.setItem('mock-delay:workspaces', String(seed.holdMs))
    sessionStorage.setItem('e2e-loading-seeded', '1')
  }, { user, workspaces, theme, holdMs })
  await page.goto('/')
  const status = page.getByRole('status', { name: 'Loading Zentra' })
  await expect(status).toBeVisible({ timeout: 60_000 })
  return status
}

/** The colour the page actually paints behind the loader, read from the token it should use. */
export function canvasColour(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector('main.workspace-loading')
    if (!main) throw new Error('The loading screen is not on the page.')
    const token = getComputedStyle(document.documentElement).getPropertyValue('--surface-canvas').trim()
    const probe = document.createElement('div')
    probe.style.backgroundColor = token
    document.body.append(probe)
    const expected = getComputedStyle(probe).backgroundColor
    probe.remove()
    const style = getComputedStyle(main)
    return { token, expected, background: style.backgroundColor, image: style.backgroundImage }
  })
}

/** stroke-dashoffset in user units (pathLength=1), whatever unit the computed value reports. */
export function inkOffset(page: Page) {
  return page.locator('.zentra-drawn-ink').evaluate((element) => parseFloat(getComputedStyle(element).strokeDashoffset))
}
