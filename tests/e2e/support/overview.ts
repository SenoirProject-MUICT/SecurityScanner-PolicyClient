import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { buildMockSeed, MOCK_KEYS, MOCK_WORKSPACE_ID, type MockScenario } from './seed-mock'

export type OverviewMockScenario =
  | 'calm'
  | 'busy'
  | 'few'
  | 'no-github'
  | 'no-scans'
  | 'no-scans-in-range'
  | 'before-start'
  | 'audit-not-kept'
  | 'audit-partial'
  | 'untrusted'
  | 'advisory-only'
  | 'retained-scans'

export type OverviewOptions = {
  scenario?: MockScenario
  overviewScenario?: OverviewMockScenario
  role?: 'owner' | 'security_admin' | 'reviewer'
  /** Replaces whole localStorage keys after the scenario seed. */
  storage?: Record<string, string>
  /** SessionStorage entries set before navigation (for mock failures/delays/scenarios). */
  session?: Record<string, string>
  query?: string
  theme?: 'light' | 'dark'
  path?: string
}

export const WORKSPACE_ID = MOCK_WORKSPACE_ID

function withRole(storage: Record<string, string>, role?: 'owner' | 'security_admin' | 'reviewer') {
  if (!role || role === 'owner') return storage
  const raw = storage[MOCK_KEYS.workspaces]
  if (!raw) return storage
  const data = JSON.parse(raw) as { workspaces: Array<Record<string, unknown>>; members: Array<Record<string, unknown>> }
  const nextMembers = data.members.map((member) =>
    member.userId === 'mock-e2e-admin' ? { ...member, role } : member,
  )
  return { ...storage, [MOCK_KEYS.workspaces]: JSON.stringify({ ...data, members: nextMembers }) }
}

export async function seedOverview(page: Page, options: OverviewOptions = {}) {
  const seed = buildMockSeed(options.scenario ?? 'rich')
  let storage = { ...seed.storage, ...(options.storage ?? {}) }
  storage = withRole(storage, options.role)
  if (options.theme) storage[MOCK_KEYS.theme] = options.theme

  const session: Record<string, string> = { ...(options.session ?? {}) }
  if (options.overviewScenario) session['mock-scenario:overview'] = options.overviewScenario

  await page.addInitScript(
    ({ local, sess }) => {
      for (const [key, value] of Object.entries(local)) localStorage.setItem(key, value)
      for (const [key, value] of Object.entries(sess)) sessionStorage.setItem(key, value)
    },
    { local: storage, sess: session },
  )

  const qs = options.query ? (options.query.startsWith('?') ? options.query : `?${options.query}`) : ''
  await page.goto(`/${WORKSPACE_ID}${options.path ?? ''}${qs}`)
  return seed
}

export async function openOverview(page: Page, options: OverviewOptions = {}) {
  const seed = await seedOverview(page, options)
  await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible()
  await waitForLoaded(page)
  return seed
}

export async function waitForLoaded(page: Page) {
  await expect(page.locator('.overview-page')).toBeVisible()
  await expect(page.locator('.overview-page [data-slot="skeleton"]')).toHaveCount(0)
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
