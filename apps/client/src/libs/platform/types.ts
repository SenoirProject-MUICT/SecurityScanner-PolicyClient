export type AuditArea = 'update' | 'github' | 'limits' | 'owner' | 'flags' | 'maintenance'

export type PlatformMeInfo = {
  isPlatformOwner: boolean
  setupCompleted: boolean
}

export type PlatformUpdateLatest = {
  version: string
  tag: string
  publishedAt: string | null
  url: string
}

export type PlatformUpdateJobSummary = {
  token: string
  to: string
  state: string
}

export type PlatformUpdateInfo = {
  currentVersion: string
  installedAt: string | null
  latest: PlatformUpdateLatest | null
  releasesBehind: number
  updateAvailable: boolean
  canUpdate: boolean
  blockedReason: string | null
  manualSteps: string[]
  checkedAt: string | null
  checkError: string | null
  enabled: boolean
  job: PlatformUpdateJobSummary | null
}

export type GithubProblemKind = 'lost_permission' | 'not_found' | 'rate_limited' | 'other'

export type GithubSyncProblem = {
  kind: GithubProblemKind
  count: number
  since: string | null
}

export type PlatformGithubInfo = {
  connected: boolean
  source: 'in_app' | 'server_settings' | null
  app: {
    name: string
    slug: string
    url: string
    createdAt: string | null
  } | null
  target: {
    login: string
    type: 'Organization' | 'User'
  } | null
  installation: 'active' | 'suspended' | 'uninstalled' | null
  manageUrl: string | null
  sync: {
    lastSuccessAt: string | null
    lastAttemptAt: string | null
    total: number
    healthy: number
    failing: number
    problems: GithubSyncProblem[]
  } | null
  canReplace: boolean
  checkError: string | null
  checkedAt: string
}

export type GithubAppHealth = {
  state: 'ok' | 'degraded' | 'suspended' | 'uninstalled' | 'not_connected'
  since: string
}

export type RateLimitKey =
  | 'signInFailuresPerEmail'
  | 'signInFailuresPerAddress'
  | 'passwordChangeFailuresPerUser'
  | 'windowMinutes'

export type RateLimitValues = Record<RateLimitKey, number>
export type RateLimitBound = { min: number; max: number }

export type PlatformRateLimits = {
  values: RateLimitValues
  defaults: RateLimitValues
  bounds: Record<RateLimitKey, RateLimitBound>
  locked: {
    setupCodeFailuresPerAddress: number
    setupCodeFailuresTotal: number
  }
  version: number
}

export type AuditItem = {
  id: number
  at: string
  actorName: string
  summary: string
  note: string | null
}

export type PlatformAuditPage = {
  items: AuditItem[]
  nextBefore: number | null
}

export type PendingOwnerTransfer = {
  id: string
  toEmail: string
  createdAt: string
  expiresAt: string
}

export type PlatformOwnerInfo = {
  owner: {
    name: string
    since: string | null
  }
  pendingTransfer: PendingOwnerTransfer | null
}

export type CreatedOwnerTransfer = {
  id: string
  toEmail: string
  expiresAt: string
}

export type OwnershipOffer = {
  id: string
  fromName: string
  expiresAt: string
}

export type PlatformGithubManifestInput = {
  target: 'personal' | 'organization'
  organization?: string
  public?: boolean
  replace?: boolean
  confirmSlug?: string
}

export type PlatformGithubManifestResult = {
  postUrl: string
  manifest: unknown
}
