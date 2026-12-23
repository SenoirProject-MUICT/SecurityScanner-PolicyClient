/**
 * Shared "Needs attention" rules for repositories and pull requests.
 * Pure module with no React, hooks, or path aliases so both Overview, Repositories,
 * and Playwright tests import the exact same rule.
 */

export type AttentionPullRequestLike = {
  repositoryId: string
  state?: 'open' | 'closed' | 'merged'
  checksState: 'success' | 'failure' | 'pending' | null
  isDraft: boolean
  updatedAt: string
}

export type RepositoryAttentionSummary = {
  failing: number
  drafts: number
  updatedAt: string
}

/** Open pull requests whose head check rollup is failing need attention. */
export function pullRequestNeedsAttention(
  request: Pick<AttentionPullRequestLike, 'state' | 'checksState'>
): boolean {
  return (request.state ?? 'open') === 'open' && request.checksState === 'failure'
}

/** Total pull requests needing attention across a list. */
export function countAttentionPullRequests(
  requests: readonly Pick<AttentionPullRequestLike, 'state' | 'checksState'>[]
): number {
  let count = 0
  for (const request of requests) {
    if (pullRequestNeedsAttention(request)) count += 1
  }
  return count
}

/** Per-repository open pull request summary using the same attention rule as Overview. */
export function summarizeRepositoryAttention(
  requests: readonly AttentionPullRequestLike[]
): Map<string, RepositoryAttentionSummary> {
  const summaries = new Map<string, RepositoryAttentionSummary>()
  for (const request of requests) {
    if ((request.state ?? 'open') !== 'open') continue
    const current = summaries.get(request.repositoryId) ?? {
      failing: 0,
      drafts: 0,
      updatedAt: request.updatedAt,
    }
    summaries.set(request.repositoryId, {
      failing: current.failing + (pullRequestNeedsAttention(request) ? 1 : 0),
      drafts: current.drafts + (request.isDraft ? 1 : 0),
      updatedAt: request.updatedAt > current.updatedAt ? request.updatedAt : current.updatedAt,
    })
  }
  return summaries
}

export function failedSyncRepositoryCount(
  connections: readonly { syncError: string | null; repositories: readonly { syncStatus: string }[] }[]
): number {
  return connections.reduce((sum, connection) => {
    const failed = connection.repositories.filter((repository) => repository.syncStatus === 'failed').length
    return sum + (failed || (connection.syncError ? 1 : 0))
  }, 0)
}
