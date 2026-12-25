import { ApiError } from '@/libs/api/client'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { AUDIT_PAGE_SIZE } from './api'
import { sampleEntries } from './mock-entries'
import type { AuditEntry, AuditQuery, AuditRepository } from './types'

/**
 * The audit log without a server. A workspace starts with one sample entry of every action. A test replaces them
 * through localStorage, and makes a request fail or hit a server limit through this tab's sessionStorage.
 */
const STORAGE_KEY = 'policy-desk.audit-log.v1'
const FILE_LIMIT = 50_000

/** `finishes` is the number of the "started" entry this one is the outcome of. */
type MockEntry = AuditEntry & { finishes?: string }
type Stored = Record<string, MockEntry[]>

function read(): Stored {
  try { return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Stored } catch { return {} }
}

function currentUser() {
  try { return JSON.parse(window.localStorage.getItem('policy-desk.mock-auth.v1') ?? 'null') as { id: string; name: string } | null } catch { return null }
}

function entriesOf(workspaceId: string): MockEntry[] {
  const stored = read()
  if (!stored[workspaceId]) {
    stored[workspaceId] = sampleEntries(new Date())
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
  }
  return stored[workspaceId]
}

const flag = (name: string) => { try { return window.sessionStorage.getItem(name) } catch { return null } }

async function request(name: string) {
  await simulateMockLoading(name)
  if (flag('mock-audit-forbidden')) throw new ApiError('Only the workspace owner and security admins can read the audit log.', 403)
  failMockRequest(name)
}

const newestFirst = (first: AuditEntry, second: AuditEntry) => second.occurred_at.localeCompare(first.occurred_at) || Number(second.id) - Number(first.id)

function matching(workspaceId: string, { actor_id, category, q, from, to }: AuditQuery) {
  const search = q?.toLocaleLowerCase()
  const start = from ? Date.parse(from) : -Infinity
  const end = to ? Date.parse(to) : Infinity
  const entries = entriesOf(workspaceId)
  // As on the server, a finished operation is shown by its outcome only.
  const finished = new Set(entries.map((entry) => entry.finishes))
  return entries.filter((entry) => !finished.has(entry.id)).filter((entry) => {
    const time = Date.parse(entry.occurred_at)
    return time >= start && time < end
      && (!actor_id || entry.actor.id === actor_id)
      && (!category || entry.category === category)
      && (!search || entry.target.label.toLocaleLowerCase().includes(search))
  }).sort(newestFirst)
}

/** A leading apostrophe keeps a spreadsheet from reading a name as a formula. */
const cell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`

const json = (value: unknown) => value === undefined ? '' : JSON.stringify(value)

export const mockAuditRepository: AuditRepository = {
  async list(workspaceId, query, cursor) {
    await request(cursor ? 'audit-log-older' : 'audit-log')
    const all = matching(workspaceId, query)
    const start = cursor ? all.findIndex((entry) => entry.id === cursor) + 1 : 0
    const items = all.slice(start, start + AUDIT_PAGE_SIZE)
    return { items, next_cursor: start + AUDIT_PAGE_SIZE < all.length ? items[items.length - 1].id : null }
  },
  async count(workspaceId, query) {
    await request('audit-log-count')
    if (flag('mock-audit-over-limit')) return { count: FILE_LIMIT, over_limit: true }
    return { count: matching(workspaceId, query).length, over_limit: false }
  },
  async entry(workspaceId, entryId) {
    await request('audit-log-entry')
    const entries = entriesOf(workspaceId)
    const found = entries.find((entry) => entry.finishes === entryId) ?? entries.find((entry) => entry.id === entryId)
    if (!found) throw new ApiError('This entry isn’t in this log.', 404)
    return found
  },
  async people(workspaceId) {
    await request('audit-log-people')
    const people = new Map(entriesOf(workspaceId).filter((entry) => entry.actor.kind === 'user' && entry.actor.id).map((entry) => [entry.actor.id!, entry.actor.name]))
    return [...people].map(([id, name]) => ({ id, name })).sort((first, second) => first.name.localeCompare(second.name))
  },
  async download(workspaceId, query) {
    await request('audit-log-download')
    const wait = Number(flag('mock-audit-rate-limit'))
    if (wait) throw new ApiError('Too many downloads.', 429, { retryAfterSeconds: wait })
    if (flag('mock-audit-over-limit')) throw new ApiError('Too many entries match.', 413)
    if (flag('mock-audit-cut-short')) throw new ApiError('The audit log download was cut short. Try again.', 409)
    const rows = matching(workspaceId, query)
    const { q, ...filters } = query
    const csv = [
      ['UTC time', 'person', 'person ID', 'role', 'kind', 'action', 'outcome', 'target', 'target ID', 'before', 'after', 'details', 'entry ID'],
      ...rows.map((entry) => {
        const { before, after, ...others } = entry.details
        return [entry.occurred_at, entry.actor.name, entry.actor.id ?? '', entry.actor.role ?? '', entry.actor.kind, entry.action, entry.outcome,
          entry.target.label, entry.target.id ?? '', json(before), json(after), json(others), entry.id]
      }),
    ].map((row) => row.map(cell).join(',')).join('\r\n')
    const user = currentUser()
    const stored = read()
    stored[workspaceId] = [{
      id: String(Math.max(0, ...entriesOf(workspaceId).map((entry) => Number(entry.id))) + 1),
      occurred_at: new Date().toISOString(),
      actor: { kind: 'user', id: user?.id ?? null, name: user?.name ?? '', role: null },
      category: 'audit', action: 'audit.exported', outcome: 'succeeded',
      target: { type: 'workspace', id: workspaceId, label: '' },
      // The typed search words are never kept, only that there was a search.
      details: { rows: rows.length, filters: { ...filters, ...(q ? { name_search: true } : {}) } },
    }, ...entriesOf(workspaceId)]
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
    return new Blob([csv], { type: 'text/csv' })
  },
}
