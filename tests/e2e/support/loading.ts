import type { Page } from '@playwright/test'
import { expect } from './fixtures'

const LOADING_WORKSPACE_ID = 'mock-workspace-loading'
const user = { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com', avatarUrl: null }

/** VITE_MOCK_DELAY_MS in playwright.config.ts; the mock adds it to every named delay. */
export const MOCK_BASE_DELAY_MS = 50

/** Seeds a signed-in user and holds the workspaces request back, without navigating yet. */
export async function seedLoadingSession(page: Page, { theme = 'light', holdMs = 15_000 }: { theme?: 'light' | 'dark'; holdMs?: number } = {}) {
  const now = new Date().toISOString()
  const workspaces = {
    workspaces: [{ id: LOADING_WORKSPACE_ID, name: 'E2E workspace', createdAt: now }],
    members: [{ id: 'membership-admin', workspaceId: LOADING_WORKSPACE_ID, userId: user.id, email: user.email, name: user.name, role: 'owner', status: 'active', isDefault: true, createdAt: now }],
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
}

/**
 * Opens the app with the workspaces request held back, so the full-page loading screen stays on
 * screen long enough to observe. The mock client reads the per-tab delay from sessionStorage
 * (see src/libs/mock-delay.ts), and a signed-in user keeps the protected shell waiting on it.
 */
export async function openLoadingScreen(page: Page, { theme = 'light', holdMs = 15_000 }: { theme?: 'light' | 'dark'; holdMs?: number } = {}) {
  await seedLoadingSession(page, { theme, holdMs })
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

export type LoadingProbe = {
  /** First frame the loading screen was in the DOM. */
  mountedAt: number | null
  /** First frame the Z was painted (opacity above zero). */
  visibleAt: number | null
  /** First frame the wrapper cross-fade reached full opacity. */
  wrapperShown: boolean
  /** First frame the hand-over cross-fade started (wrapper opacity falling from full). */
  exitAt: number | null
  /** First frame the app content heading was in the DOM. */
  appAt: number | null
  /** Last stroke-dashoffset observed while the loader was still mounted. */
  lastInkOffset: number | null
  /** Every setTimeout that fired, so the test can tell when the workspaces data became ready. */
  timers: { delay: number; at: number }[]
}

/**
 * For tests on a fake clock: CSS animations ignore it and run in real time, so the mark could fade
 * in while the page's own 150ms has not passed. Ties the loader's animations to page time instead.
 * Install before the probe, so each frame is corrected before the probe reads it.
 */
export async function tieLoaderAnimationsToPageClock(page: Page) {
  await page.addInitScript(() => {
    let mountedAt: number | null = null
    const tick = () => {
      const mark = document.querySelector('.workspace-loading .zentra-drawn')
      if (mark) {
        mountedAt ??= performance.now()
        for (const animation of mark.getAnimations({ subtree: true })) {
          animation.pause()
          animation.currentTime = performance.now() - mountedAt
        }
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/** Records the loader's timeline in the page from the first script onwards. */
export async function installLoadingProbe(page: Page, appHeading: string) {
  await page.addInitScript((heading) => {
    const probe: LoadingProbe = { mountedAt: null, visibleAt: null, wrapperShown: false, exitAt: null, appAt: null, lastInkOffset: null, timers: [] }
    Object.assign(window, { __loadingProbe: probe })
    const originalSetTimeout = window.setTimeout.bind(window)
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const delay = Number(timeout) || 0
      return originalSetTimeout(() => {
        probe.timers.push({ delay, at: performance.now() })
        if (typeof handler === 'function') handler(...args)
      }, delay)
    }) as typeof window.setTimeout
    const tick = () => {
      const loader = document.querySelector('.workspace-loading')
      const mark = loader?.querySelector('.zentra-drawn')
      if (loader && probe.mountedAt === null) probe.mountedAt = performance.now()
      if (mark && loader && getComputedStyle(loader).visibility !== 'hidden' && Number(getComputedStyle(mark).opacity) > 0.01 && probe.visibleAt === null) probe.visibleAt = performance.now()
      const ink = loader?.querySelector('.zentra-drawn-ink')
      if (ink) probe.lastInkOffset = parseFloat(getComputedStyle(ink).strokeDashoffset)
      const wrapper = document.querySelector('.workspace-transition')
      if (wrapper) {
        const opacity = Number(getComputedStyle(wrapper).opacity)
        if (opacity >= 0.99) probe.wrapperShown = true
        else if (probe.wrapperShown && probe.exitAt === null) probe.exitAt = performance.now()
      }
      if (probe.appAt === null && [...document.querySelectorAll('h1')].some((element) => element.textContent?.includes(heading))) probe.appAt = performance.now()
      if (probe.appAt === null) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, appHeading)
}

export function readLoadingProbe(page: Page) {
  return page.evaluate(() => (window as unknown as { __loadingProbe: LoadingProbe }).__loadingProbe)
}

/** The workspaces request is the last timer with the named delay; when it fires, the data is ready. */
export function readyAt(probe: LoadingProbe, holdMs: number) {
  const delay = MOCK_BASE_DELAY_MS + holdMs
  const matches = probe.timers.filter((timer) => timer.delay === delay)
  if (matches.length) return matches[matches.length - 1].at
  return probe.timers.reduce((latest, timer) => (timer.at > latest.at ? timer : latest), { delay: 0, at: Number.NaN }).at
}
