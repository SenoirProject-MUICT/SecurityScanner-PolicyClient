import dayjs from 'dayjs'
import type { DisconnectedRepository } from './types'

export const onDate = (timestamp: string) => dayjs(timestamp).format('MMM D, YYYY')

type Gone = Pick<DisconnectedRepository, 'account_login' | 'disconnected_reason'>

/** Why the repository can't be read, as the start of a sentence. */
export function goneBecause({ account_login, disconnected_reason }: Gone) {
  return disconnected_reason === 'repository_removed' ? 'This repository was removed from the GitHub App' : `${account_login ?? 'GitHub'} is disconnected`
}

/** The kept title, or what can be said without one. */
export function scanTitle({ pr_title, pr_number }: { pr_title?: string | null; pr_number: number | null }) {
  return pr_title ?? (pr_number != null ? `Pull request #${pr_number}` : 'Scan')
}
