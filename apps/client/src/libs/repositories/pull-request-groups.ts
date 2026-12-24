import type { ChecksState, ReviewRequest } from './types'

export type PullRequestGroupId = 'waiting' | 'attention' | 'rest'
export type PullRequestChecksFilter = '' | ChecksState
export type PullRequestFilters = {
  /** Repository names (not ids), so the address stays readable. */
  repos: string[]
  checks: PullRequestChecksFilter
  authors: string[]
  hideDrafts: boolean
  query: string
}

export const EMPTY_FILTERS: PullRequestFilters = { repos: [], checks: '', authors: [], hideDrafts: false, query: '' }
export const CHECKS_FILTER_OPTIONS: Array<{ value: PullRequestChecksFilter; label: string }> = [
  { value: '', label: 'Any' },
  { value: 'failure', label: 'Failed' },
  { value: 'pending', label: 'Running' },
  { value: 'success', label: 'Passed' },
]

export function repositoryName(request: Pick<ReviewRequest, 'repositoryFullName'>, shared?: ReadonlySet<string>) {
  const name = request.repositoryFullName.split('/').pop() || request.repositoryFullName
  return shared?.has(name) ? request.repositoryFullName : name
}

/** Names more than one repository goes by (the same name under two accounts), so those are shown in full. */
export function sharedRepositoryNames(repositories: readonly { name: string }[]): ReadonlySet<string> {
  const seen = new Set<string>()
  return new Set(repositories.map((repository) => repository.name).filter((name) => seen.size === seen.add(name).size))
}

export function readFilters(params: URLSearchParams): PullRequestFilters {
  const checks = params.get('checks')
  return {
    repos: params.getAll('repo'),
    checks: checks === 'failure' || checks === 'pending' || checks === 'success' ? checks : '',
    authors: params.getAll('author'),
    hideDrafts: params.get('drafts') === 'hide',
    query: params.get('q') ?? '',
  }
}

export function writeFilters(params: URLSearchParams, filters: PullRequestFilters) {
  for (const key of ['repo', 'checks', 'author', 'drafts', 'q']) params.delete(key)
  for (const repo of filters.repos) params.append('repo', repo)
  if (filters.checks) params.set('checks', filters.checks)
  for (const author of filters.authors) params.append('author', author)
  if (filters.hideDrafts) params.set('drafts', 'hide')
  if (filters.query) params.set('q', filters.query)
  return params
}

/** Filters set in the side sheet; the search box is counted separately. */
export function sheetFilterCount(filters: PullRequestFilters) {
  return filters.repos.length + filters.authors.length + (filters.checks ? 1 : 0) + (filters.hideDrafts ? 1 : 0)
}

export function applyFilters(requests: ReviewRequest[], filters: PullRequestFilters, shared?: ReadonlySet<string>) {
  const term = filters.query.trim().toLowerCase()
  return requests.filter((request) =>
    (!filters.repos.length || filters.repos.includes(repositoryName(request, shared)))
    && (!filters.checks || request.checksState === filters.checks)
    && (!filters.authors.length || filters.authors.includes(request.author.login))
    && (!filters.hideDrafts || !request.isDraft)
    && (!term || [request.title, request.author.login, request.sourceBranch, `#${request.number}`, repositoryName(request, shared)].some((value) => value.toLowerCase().includes(term))))
}

/**
 * Hook for the "Waiting for you" group. It needs data that does not exist yet (security reviews assigned to
 * the signed-in person); until the scanner work provides it, nobody is waited for and the group stays hidden.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function isWaitingForYou(_request: ReviewRequest) { return false }

/** A pull request someone should look at: its checks failed. Scanner blocks and reviews join this later. */
export function needsAttention(request: ReviewRequest) { return request.state === 'open' && request.checksState === 'failure' }

export const GROUP_LABELS: Record<PullRequestGroupId, string> = { waiting: 'Waiting for you', attention: 'Needs attention', rest: 'Everything else' }

export function groupPullRequests(requests: ReviewRequest[]): Array<{ id: PullRequestGroupId; label: string; requests: ReviewRequest[] }> {
  const groups: Record<PullRequestGroupId, ReviewRequest[]> = { waiting: [], attention: [], rest: [] }
  for (const request of requests) groups[isWaitingForYou(request) ? 'waiting' : needsAttention(request) ? 'attention' : 'rest'].push(request)
  return (['waiting', 'attention', 'rest'] as const).filter((id) => groups[id].length).map((id) => ({ id, label: GROUP_LABELS[id], requests: groups[id] }))
}
