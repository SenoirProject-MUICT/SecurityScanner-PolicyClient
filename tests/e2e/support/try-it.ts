import type { Page, Request, Route } from '@playwright/test'
import { expect } from './fixtures'

/** Looks like a key, opens nothing. */
export const SAMPLE_KEY = 'pdk_live_sample0not0a0real0key0000'
export const SAMPLE_WORKSPACE = '00000000-0000-4000-8000-000000000001'

/** The two addresses the form can call, whatever server the client was built for. */
export const API_CALLS = /\/api\/v1\/(scanner\/policies|workspaces\/[^/]+\/policies)(\?|$)/

const policy = (name: string, enabled: boolean) => ({ id: `id-${name}`, name, version: 1, status: enabled ? 'active' : 'inactive', severity: 'high', enabled })

export const scannerBody = (policies = [policy('Require MFA for production deploys', true), policy('Rotate signing keys', false)]) =>
  ({ workspaceId: SAMPLE_WORKSPACE, asOf: '2026-01-20', count: policies.length, policies, generatedAt: '2026-01-20T12:30:00+00:00', contentHash: 'sha256:sample' })

export const manyPolicies = (count: number) => scannerBody(Array.from({ length: count }, (_, index) => policy(`Sample policy ${index + 1}`, true)))

export const listBody = (items = [{ id: 'a', name: 'Require MFA', status: 'active' }, { id: 'b', name: 'Rotate keys', status: 'active' }], total = items.length) =>
  ({ items, limit: 50, offset: 0, total })

export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> }

/** Answers one call the way the API does for a browser on another origin. */
export function answer(route: Route, { status = 200, body, headers = {} }: Reply = {}) {
  return route.fulfill({
    status,
    headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'ETag, Retry-After', 'content-type': 'application/json', ...headers },
    body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body),
  })
}

/** Replies in order, the last one again and again. Returns the calls that were made. */
export async function mockApi(page: Page, ...replies: Reply[]) {
  const calls: Request[] = []
  await page.route(API_CALLS, (route) => {
    calls.push(route.request())
    return answer(route, replies[Math.min(calls.length, replies.length) - 1])
  })
  return calls
}

/** Leaves every call unanswered. */
export async function holdApi(page: Page) {
  const calls: Request[] = []
  await page.route(API_CALLS, (route) => { calls.push(route.request()) })
  return calls
}

export const tryHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Try a real call' })
export const keyField = (page: Page) => page.getByLabel(/^API key/)
export const sendButton = (page: Page) => page.getByRole('button', { name: 'Send', exact: true })
export const reply = (page: Page) => page.getByRole('region', { name: 'Reply' })

export async function openTryIt(page: Page, query = '') {
  await page.goto(`/help/api/try${query}`)
  await expect(tryHeading(page)).toBeVisible()
}

export async function send(page: Page, key = SAMPLE_KEY) {
  await keyField(page).fill(key)
  await sendButton(page).click()
}
