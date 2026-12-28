export type SearchGroupId =
  | 'policies'
  | 'pullRequests'
  | 'reviews'
  | 'repositories'
  | 'members'
  | 'pages'
  | 'help'

export type SearchPermission =
  | 'reviewScans'
  | 'manageMembers'
  | 'workspaceSettings'
  | 'accessTrainingData'
  | 'manageApiKeys'
  | 'readAuditLog'
  | 'draftWithAi'
  | 'platformOwner'
  | 'ownershipOffer'

export type SearchIconKind =
  | 'policy'
  | 'pullRequest'
  | 'pullRequestMerged'
  | 'pullRequestClosed'
  | 'review'
  | 'repository'
  | 'member'
  | 'overview'
  | 'page'
  | 'settings'
  | 'help'

export type SearchStatusTone = 'ok' | 'warn' | 'muted' | 'bad' | 'open' | 'merged' | 'closed'

export type SearchPolicyLifecycle = 'active' | 'scheduled' | 'pending' | 'rejected' | 'draft' | 'inactive'

export type SearchPermissionContext = {
  role: 'owner' | 'security_admin' | 'reviewer' | null | undefined
  isPlatformOwner: boolean
  hasOwnershipOffer: boolean
  draftWithAiEnabled: boolean
}

export type SearchItem = {
  id: string
  group: SearchGroupId
  title: string
  subtitle: string
  to: string
  icon: SearchIconKind
  statusLabel?: string
  statusTone?: SearchStatusTone
  policyLifecycle?: SearchPolicyLifecycle
  requiredPermission?: SearchPermission
}

export type LocalSearchCandidate = SearchItem & {
  keywords: string
  /** Optional fallback subtitle lines shown only when the query matches outside the title. */
  matchDetails?: string[]
}

/** Minimal data kept in browser storage for "Opened lately". */
export type RecentSearchItem = {
  id: string
  group: SearchGroupId
  title: string
  subtitle: string
  to: string
  icon: SearchIconKind
  statusLabel?: string
  statusTone?: SearchStatusTone
  policyLifecycle?: SearchPolicyLifecycle
  requiredPermission?: SearchPermission
}

export type PullRequestSearchResult = {
  id: string
  repository_id: string
  repository_full_name: string
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  is_draft: boolean
  updated_at: string
}

export type SecurityReviewSearchResult = {
  id: string
  repository_id: string
  repository_full_name: string
  pr_number: number | null
  title: string | null
  status: 'open' | 'completed' | 'superseded'
  decision: 'safe' | 'risky' | null
  severity: 'info' | 'low' | 'medium' | 'high' | 'critical' | null
  suggested_severity: 'info' | 'low' | 'medium' | 'high' | 'critical' | null
  created_at: string
  repository_disconnected_at: string | null
}

export type ServerSearchResults = {
  pull_requests: PullRequestSearchResult[]
  reviews: SecurityReviewSearchResult[]
}

export const SEARCH_GROUP_ORDER: readonly SearchGroupId[] = [
  'policies',
  'pullRequests',
  'reviews',
  'repositories',
  'members',
  'pages',
  'help',
]

export const SEARCH_GROUP_LABELS: Record<SearchGroupId, string> = {
  policies: 'Policies',
  pullRequests: 'Pull requests',
  reviews: 'Security reviews',
  repositories: 'Repositories',
  members: 'Members',
  pages: 'Pages and settings',
  help: 'Help',
}

export const SEARCH_GROUP_SINGULAR: Record<SearchGroupId, string> = {
  policies: 'Policy',
  pullRequests: 'Pull request',
  reviews: 'Security review',
  repositories: 'Repository',
  members: 'Member',
  pages: 'Page',
  help: 'Help',
}

export const GROUP_PREVIEW_LIMIT = 3
export const GROUP_EXPANDED_LIMIT = 9
