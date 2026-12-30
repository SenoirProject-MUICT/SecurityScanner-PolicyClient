import type { AccountDeletionState } from './types.ts'

const POLL_INTERVAL_MS = 3000

/**
 * How often to check deletion status. A terminal receipt answer stops the timer even when
 * cached `deleting`/`delayed` data is retained by a failed refetch; temporary failures continue.
 */
export function accountDeletionPollInterval(data: AccountDeletionState | undefined, error: unknown): number | false {
  if (error && typeof error === 'object') {
    const { code, status } = error as { code?: unknown; status?: unknown }
    if (code === 'receipt_unavailable' || status === 404) return false
  }
  return data === 'deleting' || data === 'delayed' ? POLL_INTERVAL_MS : false
}
