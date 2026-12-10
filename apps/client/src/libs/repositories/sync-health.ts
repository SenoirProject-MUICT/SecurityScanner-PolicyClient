import type { RepositoryConnection } from './types'

/**
 * How old the last sync may be before the Code review page warns that its counts may be out of date.
 * This is the only place the limit is set: no logic or wording repeats it.
 */
export const OUT_OF_DATE_AFTER_MS = 24 * 60 * 60 * 1000

/** Something that went wrong with the connection as a whole, so none of its counts can be trusted as current. */
export type ConnectionProblem = 'suspended' | 'failed' | 'stale'

/** Never synced is unknown rather than out of date. */
export function isOutOfDate(lastSyncedAt: string | null, now: number) {
  return lastSyncedAt !== null && now - Date.parse(lastSyncedAt) > OUT_OF_DATE_AFTER_MS
}

export function connectionProblem(connection: Pick<RepositoryConnection, 'status' | 'syncError' | 'lastSyncedAt'>, now: number): ConnectionProblem | null {
  if (connection.status === 'suspended') return 'suspended'
  if (connection.syncError) return 'failed'
  return isOutOfDate(connection.lastSyncedAt, now) ? 'stale' : null
}

/**
 * The date to put on counts that are no longer current: the oldest sync behind them. Repositories that
 * failed are dated on their own rows, so they do not drag the rest back.
 */
export function countsAsOf(connection: Pick<RepositoryConnection, 'lastSyncedAt' | 'repositories'>) {
  const synced = connection.repositories
    .filter((repository) => repository.isLinked && repository.syncStatus !== 'failed')
    .map((repository) => repository.lastSyncedAt)
    .filter((value): value is string => value !== null)
    .sort()
  return synced[0] ?? connection.lastSyncedAt
}
