import dayjs from 'dayjs'
import i18n from '../i18n/index.ts'
import { formatMonthDay, formatMonthDayYear } from '../format/index.ts'
import type { DisconnectedRepository } from './types'

const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:repositories.disconnected.${key}`, { ...(opts ?? {}), lng: i18n.language })

export const onDate = (timestamp: string) => formatMonthDayYear(timestamp)

type Gone = Pick<DisconnectedRepository, 'account_login' | 'disconnected_reason'>

type Connected = { accountLogin: string }

/** The connection for the repository's own account, when that account is connected (again). */
export function ownConnection<T extends Connected>({ account_login }: Gone, connections: T[] | null) {
  return connections?.find((connection) => connection.accountLogin === account_login) ?? null
}

/**
 * Why the repository can't be read now, as the start of a sentence. The stored reason says what
 * happened then; the account may be connected again since. `connections` is null when unknown.
 */
export function goneBecause(repository: Gone, connections: Connected[] | null) {
  if (!connections) return tr('goneUnknown')
  if (ownConnection(repository, connections)) return tr('noAccess')
  const { account_login, disconnected_reason } = repository
  return disconnected_reason === 'repository_removed' ? tr('removed') : tr('accountGone', { account: account_login ?? 'GitHub' })
}

/** "not connected from Nov 4 to Dec 23, 2026". Imported scans from that time can be there, so "may". */
export function gapSentence({ startedAt, endedAt }: { startedAt: string; endedAt: string }) {
  const from = dayjs(startedAt)
  const span = from.isSame(endedAt, 'day') ? tr('gapDay', { date: onDate(endedAt) })
    : tr('gapRange', { from: from.isSame(endedAt, 'year') ? formatMonthDay(startedAt) : onDate(startedAt), to: onDate(endedAt) })
  return tr('gapSentence', { span })
}

/** The kept title, or what can be said without one. The number is shown by the caller, once. */
export function scanTitle({ pr_title, pr_number }: { pr_title?: string | null; pr_number: number | null }) {
  return pr_title ?? (pr_number != null ? tr('pullRequest') : tr('scan'))
}
