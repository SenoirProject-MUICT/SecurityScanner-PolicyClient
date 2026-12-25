import type { Page } from '@playwright/test'
import type { AuditEntry } from '../../../apps/client/src/libs/audit-log/types'
import { openMockWorkspace } from './mock-workspace'

/** Saturday 26 December 2026, 15:00 in Bangkok. Specs that name days set this clock. */
export const NOW = new Date('2026-12-26T08:00:00Z')

const categories: Record<string, string> = {
  policy: 'policies', label: 'labels', member: 'members', join_code: 'join_codes', api_key: 'api_keys', github: 'github',
  repository: 'github', scanner: 'scanner', pull_request: 'pull_requests', review: 'reviews', risk_type: 'reviews',
  training: 'training', workspace: 'workspace', audit: 'audit',
}

export const people = {
  mina: { kind: 'user', id: 'actor-mina', name: 'Mina Sato', role: 'security_admin' },
  owen: { kind: 'user', id: 'actor-owen', name: 'Owen Hart', role: 'owner' },
  jonas: { kind: 'user', id: 'actor-jonas', name: 'Jonas Okafor', role: null },
  github: { kind: 'webhook', id: null, name: '' },
  zentra: { kind: 'system', id: null, name: '' },
  unknown: { kind: 'unknown', id: null, name: '' },
} satisfies Record<string, AuditEntry['actor']>

type Seed = { id: string; at: string; action: string; label?: string; targetId?: string; actor?: AuditEntry['actor']; details?: Record<string, unknown>; outcome?: AuditEntry['outcome'] }

export function auditEntry({ id, at, action, label = '', targetId, actor = people.mina, details = {}, outcome = 'succeeded' }: Seed): AuditEntry {
  const family = action.split('.')[0]
  return { id, occurred_at: at, actor, action, category: categories[family] ?? 'workspace', outcome, target: { type: family, id: targetId ?? null, label }, details }
}

/** A short log across several days, newest first. */
export const story = (): AuditEntry[] => [
  auditEntry({ id: '1840', at: '2026-12-26T07:32:10Z', action: 'policy.approved', label: 'Block secrets in skills', targetId: 'p1' }),
  auditEntry({ id: '1839', at: '2026-12-26T07:05:41Z', action: 'member.role_changed', label: 'Priya Nair', actor: people.owen, details: { before: { role: 'reviewer' }, after: { role: 'security_admin' } } }),
  auditEntry({ id: '1831', at: '2026-12-26T06:02:37Z', action: 'pull_request.merged', label: 'skills-library #91', outcome: 'failed', details: { method: 'squash' } }),
  auditEntry({ id: '1827', at: '2026-12-26T04:20:55Z', action: 'review.decided', label: 'payments-api #214', details: { decision: 'risky', severity: 'high', risk_keys: ['prompt_injection', 'data_leak'], self_approval: false } }),
  auditEntry({ id: '1810', at: '2026-12-26T01:47:00Z', action: 'github.unsuspended', label: 'fernwood-labs', actor: people.github }),
  auditEntry({ id: '1786', at: '2026-12-25T08:05:50Z', action: 'pull_request.merged', label: 'skills-library #88', outcome: 'started', details: { method: 'merge' } }),
  auditEntry({ id: '1700', at: '2026-12-21T02:12:00Z', action: 'api_key.revoked', label: 'Old build server', actor: people.jonas }),
  auditEntry({ id: '1537', at: '2026-12-18T03:03:59Z', action: 'workspace.audit_started', actor: people.zentra }),
]

/** `count` entries a minute apart, for paging. */
export const many = (count: number) => Array.from({ length: count }, (_, index) => auditEntry({
  id: String(5000 - index),
  at: new Date(NOW.getTime() - (index + 1) * 60_000).toISOString(),
  action: 'label.created',
  label: `Label ${index + 1}`,
}))

export async function seedEntries(page: Page, workspaceId: string, entries: AuditEntry[]) {
  await page.evaluate(({ workspaceId, entries }) => {
    localStorage.setItem('policy-desk.audit-log.v1', JSON.stringify({ [workspaceId]: entries }))
  }, { workspaceId, entries })
}

type Options = { entries?: AuditEntry[]; query?: string; role?: 'owner' | 'security_admin' | 'reviewer'; theme?: 'light' | 'dark'; flags?: Record<string, string> }

export async function openAuditLog(page: Page, { entries = story(), query = '', role = 'owner', theme, flags = {} }: Options = {}) {
  const { workspaceId, user } = await openMockWorkspace(page, { role, theme })
  await seedEntries(page, workspaceId, entries)
  await page.evaluate((flags) => { for (const [name, value] of Object.entries(flags)) sessionStorage.setItem(name, value) }, flags)
  await page.goto(`/${workspaceId}/audit-log${query}`)
  return { workspaceId, user }
}

export const setFlag = (page: Page, name: string, value: string | null) => page.evaluate(({ name, value }) => {
  if (value === null) sessionStorage.removeItem(name)
  else sessionStorage.setItem(name, value)
}, { name, value })

export const row = (page: Page, sentence: string | RegExp) => page.getByRole('button', { name: sentence })
/** The list item of a row: the row and, once open, its details. */
export const entryItem = (page: Page, sentence: string | RegExp) => page.getByRole('listitem').filter({ has: row(page, sentence) })
export const countLine = (page: Page) => page.getByTestId('audit-count')
export const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search what was changed' })
export const filtersButton = (page: Page) => page.getByRole('button', { name: /^Filters/ })
export const filterSheet = (page: Page) => page.getByRole('dialog', { name: 'Filters' })
export const chip = (page: Page, label: string) => page.getByRole('button', { name: `Remove filter: ${label}` })
export const downloadButton = (page: Page) => page.getByRole('button', { name: 'Download', exact: true })
