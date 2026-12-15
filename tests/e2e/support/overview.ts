import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { buildMockSeed, MOCK_KEYS, MOCK_WORKSPACE_ID, type MockScenario } from './seed-mock'

export type OverviewOptions = {
  scenario?: MockScenario
  /** Replaces whole localStorage keys after the scenario seed (for example MOCK_KEYS.activity). */
  storage?: Record<string, string>
  period?: number
  theme?: 'light' | 'dark'
  path?: string
}

export const WORKSPACE_ID = MOCK_WORKSPACE_ID

export async function seedOverview(page: Page, options: OverviewOptions = {}) {
  const seed = buildMockSeed(options.scenario ?? 'rich')
  const storage = { ...seed.storage, ...(options.storage ?? {}) }
  if (options.theme) storage[MOCK_KEYS.theme] = options.theme
  await page.addInitScript((values) => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, storage)
  const query = options.period ? `?period=${options.period}` : ''
  await page.goto(`/${WORKSPACE_ID}${options.path ?? ''}${query}`)
  return seed
}

export async function openOverview(page: Page, options: OverviewOptions = {}) {
  const seed = await seedOverview(page, options)
  await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible()
  await waitForLoaded(page)
  return seed
}

export async function waitForLoaded(page: Page) {
  await expect(page.locator('.overview-page .ov-stats')).toBeVisible()
  await expect(page.locator('.overview-page .ov-skel')).toHaveCount(0)
  // Let the shell's workspace and route transitions finish, so sizes are measured at rest.
  await page.waitForFunction(() => {
    const shell = document.querySelector('.workspace-transition')
    const route = document.querySelector('.route-page-content')
    const settled = (element: Element | null) => {
      if (!element) return true
      const transform = getComputedStyle(element).transform
      return transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)'
    }
    return settled(shell) && settled(route)
  }, undefined, { timeout: 2000 }).catch(() => {})
}

/** Local calendar key for a day offset from today (0 = today, negative = earlier). */
export function dayKey(offsetDays: number) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function isoDaysAgo(days: number, hour = 10) {
  const date = new Date()
  date.setDate(date.getDate() - days)
  date.setHours(hour, 0, 0, 0)
  return date.toISOString()
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function fullDayLabel(offsetDays: number) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`
}

/**
 * A small, fixed activity fixture for the chart tests: today has 5 changes
 * (2 active, 1 draft, 2 inactive), yesterday has 1 draft, three days ago has 1 scheduled,
 * and the previous 7 days have 4 changes. Two policies are created 200 days ago so the
 * legacy-activity fallback stays out of every displayed period.
 */
export function controlledChartStorage(): Record<string, string> {
  const policy = (id: string, name: string) => ({
    id,
    workspaceId: WORKSPACE_ID,
    name,
    description: '',
    labels: [],
    status: 'active',
    effectiveFrom: null,
    effectiveUntil: null,
    ownerId: 'mock-e2e-admin',
    createdBy: 'Alex Morgan',
    createdAt: isoDaysAgo(200),
    updatedAt: isoDaysAgo(200),
    version: 1,
    submittedBy: null,
    submittedAt: null,
  })
  const event = (index: number, type: string, dayOffset: number, hour = 10) => ({
    id: `controlled-activity-${index}`,
    workspaceId: WORKSPACE_ID,
    policyId: 'controlled-policy-1',
    policyName: 'Controlled policy',
    type,
    occurredAt: isoDaysAgo(dayOffset, hour),
  })
  const activity = [
    event(1, 'added', 0, 9),
    event(2, 'added', 0, 10),
    event(3, 'draft', 0, 11),
    event(4, 'removed', 0, 12),
    event(5, 'removed', 0, 13),
    event(6, 'draft', 1, 10),
    event(7, 'scheduled', 3, 10),
    event(8, 'added', 8, 10),
    event(9, 'draft', 8, 11),
    event(10, 'removed', 9, 10),
    event(11, 'added', 10, 10),
  ]
  return {
    [MOCK_KEYS.policies]: JSON.stringify([policy('controlled-policy-1', 'Controlled policy'), policy('controlled-policy-2', 'Second controlled policy')]),
    [MOCK_KEYS.activity]: JSON.stringify(activity),
  }
}
