import type { RepositoryConnection } from '@/libs/repositories/types'
import type { DisconnectedRepository } from './types'

/** What a reconnect brought back to one account; null when nothing from before is there. */
export function whatCameBack(connection: RepositoryConnection | undefined, kept: DisconnectedRepository[]) {
  if (!connection) return null
  // One unticked before the disconnect comes back unfollowed: nobody can open what it kept.
  const linked = connection.repositories.filter((repository) => repository.isLinked)
  const returned = linked.filter((repository) => repository.lastGap?.scanCount)
  if (!returned.length) return null
  // The kept list is read again after the connections, so it can still name ones that are back.
  const connected = new Set(connection.repositories.map((repository) => repository.id))
  const missing = kept.filter((repository) => repository.account_login === connection.accountLogin && repository.scan_count > 0 && !connected.has(repository.id)).length
  const total = (value: (gap: NonNullable<RepositoryConnection['repositories'][number]['lastGap']>) => number) =>
    returned.reduce((sum, repository) => sum + value(repository.lastGap!), 0)
  return {
    repositories: returned.length,
    /** For this account's rows only, including the ones nothing came back to. */
    scansByRepository: new Map(linked.map((repository) => [repository.id, repository.lastGap?.scanCount ?? 0])),
    missing,
    scans: total((gap) => gap.scanCount),
    // Zero for people who may not see reviews, who are sent null.
    reviews: total((gap) => gap.reviewCount ?? 0),
    onHold: total((gap) => gap.openReviewCount ?? 0),
  }
}

export type CameBack = NonNullable<ReturnType<typeof whatCameBack>>
