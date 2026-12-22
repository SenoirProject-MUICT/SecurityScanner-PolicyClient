import type { RepositoryAttentionSummary } from './attention'
import type { ConnectedRepository } from './types'

export type RepositorySortKey = 'open-prs' | 'needs-attention' | 'last-activity' | 'stars' | 'name'
export type RepositoryVisibilityFilter = 'all' | 'public' | 'private' | 'internal'

export type RepositoryFilters = {
  search: string
  hasOpenPrs: boolean
  needsAttention: boolean
  visibility: RepositoryVisibilityFilter
  language: string
  sort: RepositorySortKey
}

export const DEFAULT_REPOSITORY_FILTERS: RepositoryFilters = {
  search: '',
  hasOpenPrs: false,
  needsAttention: false,
  visibility: 'all',
  language: 'all',
  sort: 'open-prs',
}

export const REPOSITORY_SORT_LABELS: Record<RepositorySortKey, string> = {
  'open-prs': 'Open pull requests',
  'needs-attention': 'Needs attention',
  'last-activity': 'Last activity',
  stars: 'Stars',
  name: 'Name',
}

export const REPOSITORY_VISIBILITY_LABELS: Record<RepositoryVisibilityFilter, string> = {
  all: 'All visibility',
  public: 'Public',
  private: 'Private',
  internal: 'Internal',
}

const LANGUAGE_COLORS: Record<string, string> = {
  TypeScript: '#3178c6',
  JavaScript: '#f1e05a',
  Python: '#3572a5',
  HCL: '#844fba',
  Go: '#00add8',
  Rust: '#dea584',
  Java: '#b07219',
  MDX: '#fcb32c',
  Markdown: '#083fa1',
  Shell: '#89e051',
  CSS: '#663399',
  HTML: '#e34c26',
  Ruby: '#701516',
  'C#': '#178600',
  'C++': '#f34b7d',
  C: '#555555',
  Swift: '#f05138',
  Kotlin: '#a97bff',
  SQL: '#e38c00',
  Dockerfile: '#384d54',
  YAML: '#cb171e',
  JSON: '#292929',
  PHP: '#4f5d95',
  Vue: '#41b883',
  Svelte: '#ff3e00',
  Dart: '#00b4ab',
}

/** GitHub Linguist dot color for a repository's primary language. */
export function languageColor(language: string | null): string | null {
  const trimmed = language?.trim()
  if (!trimmed) return null
  return LANGUAGE_COLORS[trimmed] ?? 'var(--muted-foreground)'
}

export function effectiveVisibility(repository: Pick<ConnectedRepository, 'visibility' | 'isPrivate'>): ConnectedRepository['visibility'] {
  return repository.visibility ?? (repository.isPrivate ? 'private' : 'public')
}

export function visibilityLabel(visibility: ConnectedRepository['visibility']): string {
  if (visibility === 'private') return 'Private'
  if (visibility === 'internal') return 'Internal'
  return 'Public'
}

export function collectLanguages(repositories: ConnectedRepository[]): string[] {
  const unique = new Set<string>()
  for (const repository of repositories) {
    const trimmed = repository.language?.trim()
    if (trimmed) unique.add(trimmed)
  }
  return [...unique].sort((a, b) => a.localeCompare(b))
}

export function hasActiveRepositoryFilters(filters: RepositoryFilters): boolean {
  return (
    filters.search.trim() !== '' ||
    filters.hasOpenPrs ||
    filters.needsAttention ||
    filters.visibility !== 'all' ||
    filters.language !== 'all'
  )
}

export function hasOnlySearchFilter(filters: RepositoryFilters): boolean {
  return (
    filters.search.trim() !== '' &&
    !filters.hasOpenPrs &&
    !filters.needsAttention &&
    filters.visibility === 'all' &&
    filters.language === 'all'
  )
}

export function activityTimestamp(
  repository: ConnectedRepository,
  details: RepositoryAttentionSummary | undefined,
  isOld: boolean,
): string | null {
  if (!isOld && repository.openRequestCount > 0 && details?.updatedAt) return details.updatedAt
  return repository.updatedAt ?? repository.lastSyncedAt ?? null
}

function timestampValue(value: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed
}

export function filterAndSortRepositories(
  repositories: ConnectedRepository[],
  details: Map<string, RepositoryAttentionSummary>,
  filters: RepositoryFilters,
  isOldById: (repository: ConnectedRepository) => boolean,
): ConnectedRepository[] {
  const term = filters.search.trim().toLowerCase()
  const filtered = repositories.filter((repository) => {
    if (term) {
      const matchesName = repository.name.toLowerCase().includes(term)
      const matchesFullName = repository.fullName.toLowerCase().includes(term)
      const matchesDescription = (repository.description ?? '').toLowerCase().includes(term)
      const matchesLanguage = (repository.language ?? '').toLowerCase().includes(term)
      if (!matchesName && !matchesFullName && !matchesDescription && !matchesLanguage) return false
    }
    if (filters.hasOpenPrs && repository.openRequestCount === 0) return false
    if (filters.needsAttention && (details.get(repository.id)?.failing ?? 0) === 0) return false
    if (filters.visibility !== 'all' && effectiveVisibility(repository) !== filters.visibility) return false
    if (filters.language !== 'all' && repository.language !== filters.language) return false
    return true
  })

  return [...filtered].sort((a, b) => {
    switch (filters.sort) {
      case 'needs-attention': {
        const aFailing = details.get(a.id)?.failing ?? 0
        const bFailing = details.get(b.id)?.failing ?? 0
        return bFailing - aFailing || b.openRequestCount - a.openRequestCount || a.name.localeCompare(b.name)
      }
      case 'last-activity': {
        const aTime = timestampValue(activityTimestamp(a, details.get(a.id), isOldById(a)))
        const bTime = timestampValue(activityTimestamp(b, details.get(b.id), isOldById(b)))
        return bTime - aTime || a.name.localeCompare(b.name)
      }
      case 'stars':
        return (b.starsCount ?? 0) - (a.starsCount ?? 0) || a.name.localeCompare(b.name)
      case 'name':
        return a.name.localeCompare(b.name)
      case 'open-prs':
      default:
        return b.openRequestCount - a.openRequestCount || a.name.localeCompare(b.name)
    }
  })
}
