import type { RepositoryConnection } from '@/libs/repositories/types'
import type { DisconnectedRepository } from './types'

/** What a reconnect brought back to one account; null when nothing from before is there. */
export function whatCameBack(connection: RepositoryConnection | undefined, kept: DisconnectedRepository[]) {
  if (!connection) return null
  const returned = connection.repositories.filter((repository) => repository.lastGap?.scanCount)
  if (!returned.length) return null
  // The kept list is read again after the connections, so it can still name ones that are back.
  const connected = new Set(connection.repositories.map((repository) => repository.id))
  const missing = kept.filter((repository) => repository.account_login === connection.accountLogin && repository.scan_count > 0 && !connected.has(repository.id)).length
  const total = (value: (gap: NonNullable<RepositoryConnection['repositories'][number]['lastGap']>) => number) =>
    returned.reduce((sum, repository) => sum + value(repository.lastGap!), 0)
  return {
    repositoryIds: new Set(returned.map((repository) => repository.id)),
    missing,
    scans: total((gap) => gap.scanCount),
    // Zero for people who may not see reviews, who are sent null.
    reviews: total((gap) => gap.reviewCount ?? 0),
    onHold: total((gap) => gap.openReviewCount ?? 0),
  }
}

export type CameBack = NonNullable<ReturnType<typeof whatCameBack>>
