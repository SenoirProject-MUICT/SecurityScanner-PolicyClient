/**
 * The audit log as `GET /api/v1/workspaces/{id}/audit-log` returns it. `category` and `action` stay plain
 * strings, so an entry written by a newer server still reaches the page.
 */
export type AuditActorKind = 'user' | 'webhook' | 'system' | 'api_key' | 'unknown'
export type AuditOutcome = 'started' | 'succeeded' | 'failed'

export type AuditEntry = {
  id: string
  occurred_at: string
  /** `role` is the one held when it happened; it may be missing. */
  actor: { kind: AuditActorKind; id: string | null; name: string; role?: string | null }
  category: string
  action: string
  outcome: AuditOutcome
  target: { type: string; id: string | null; label: string }
  details: Record<string, unknown>
}

export type AuditPage = { items: AuditEntry[]; next_cursor: string | null }
export type AuditPerson = { id: string; name: string }
export type AuditCount = { count: number; over_limit: boolean }

/** The filters as the server takes them; `to` is not included in the range. */
export type AuditQuery = { actor_id?: string; category?: string; q?: string; from?: string; to?: string }

export type AuditRepository = {
  list(workspaceId: string, query: AuditQuery, cursor: string | null): Promise<AuditPage>
  count(workspaceId: string, query: AuditQuery): Promise<AuditCount>
  entry(workspaceId: string, entryId: string): Promise<AuditEntry>
  people(workspaceId: string): Promise<AuditPerson[]>
  download(workspaceId: string, query: AuditQuery): Promise<Blob>
}
