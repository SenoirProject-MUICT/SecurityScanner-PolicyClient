import dayjs from 'dayjs'
import type { DisconnectedRepository } from './types'

export const onDate = (timestamp: string) => dayjs(timestamp).format('MMM D, YYYY')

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
  if (!connections) return 'This repository is disconnected'
  if (ownConnection(repository, connections)) return 'The GitHub App has no access to this repository'
  const { account_login, disconnected_reason } = repository
  return disconnected_reason === 'repository_removed' ? 'This repository was removed from the GitHub App' : `${account_login ?? 'GitHub'} is disconnected`
}

/** The kept title, or what can be said without one. */
export function scanTitle({ pr_title, pr_number }: { pr_title?: string | null; pr_number: number | null }) {
  return pr_title ?? (pr_number != null ? `Pull request #${pr_number}` : 'Scan')
}
