export type RepositoryProvider = 'github'
export type RepositorySyncStatus = 'idle' | 'syncing' | 'succeeded' | 'failed'
export type RepositoryConnectionStatus = 'active' | 'suspended'
export type RepositoryVisibility = 'public' | 'private' | 'internal'

export type ConnectedRepository = {
  id: string
  connectionId: string
  provider: RepositoryProvider
  owner: string
  name: string
  fullName: string
  url: string
  defaultBranch: string
  isPrivate: boolean
  description: string | null
  language: string | null
  starsCount: number
  forksCount: number
  visibility: RepositoryVisibility
  updatedAt: string | null
  /** Only linked repositories have their pull requests imported. */
  isLinked: boolean
  syncStatus: RepositorySyncStatus
  syncError: string | null
  lastSyncedAt: string | null
  openRequestCount: number
  /** The last time it was disconnected and came back; null or absent when it never did. */
  lastGap?: RepositoryGap | null
}

/** When a repository was not connected, and how much from before then is back. */
export type RepositoryGap = {
  startedAt: string
  endedAt: string
  scanCount: number
  /** Null for people who may not see reviews. */
  reviewCount: number | null
  openReviewCount: number | null
}

export type RepositoryConnection = {
  /** Reviews that go on hold if this account is disconnected. Null for people who may not see reviews. */
  openReviewCount?: number | null
  id: string
  workspaceId: string
  provider: RepositoryProvider
  installationId: number
  accountLogin: string
  accountType: 'User' | 'Organization'
  status: RepositoryConnectionStatus
  connectedAt: string
  /** When the app's repository list was last read; null until the first import gets that far. */
  lastSyncedAt: string | null
  /** Why reading the repository list failed, if it did. */
  syncError: string | null
  /** GitHub's page for choosing which repositories the App can see. */
  manageUrl: string
  /** Every repository the App can see, linked or not. */
  repositories: ConnectedRepository[]
}

export type ReviewRequestState = 'open' | 'closed' | 'merged'
export type ReviewRequestStateFilter = ReviewRequestState | 'all'
export type ChangedFileStatus = 'added' | 'modified' | 'removed' | 'renamed'

export type ChangedFileSummary = {
  added: number
  modified: number
  removed: number
  renamed: number
  additions: number
  deletions: number
  total: number
}

export type ReviewRequest = {
  id: string
  workspaceId: string
  repositoryId: string
  repositoryFullName: string
  provider: RepositoryProvider
  number: number
  title: string
  description: string
  url: string
  state: ReviewRequestState
  isDraft: boolean
  author: { login: string; avatarUrl: string | null }
  sourceBranch: string
  targetBranch: string
  headSha: string
  baseSha: string
  fileSummary: ChangedFileSummary
  createdAt: string
  updatedAt: string
  /** CI result for the head commit as last seen; null when there are no checks or they cannot be read. */
  checksState: ChecksState | null
  closedAt: string | null
  mergedAt: string | null
  lastSyncedAt: string
}

export type ChangedFile = {
  id: string
  path: string
  previousPath: string | null
  status: ChangedFileStatus
  additions: number
  deletions: number
  changes: number
  /** GitHub omits the patch for binary and very large files. */
  patch: string | null
}

export type ReviewRequestDetail = ReviewRequest & { files: ChangedFile[] }

export type ReviewRequestFilters = { repositoryId: string | null; state: ReviewRequestStateFilter }

/** Api mode sends the browser to GitHub's install screen; mock mode connects without leaving the app. */
export type ConnectResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'connected'; connection: RepositoryConnection }

export type PendingInstallation = {
  installationId: number
  accountLogin: string
  accountType: 'User' | 'Organization'
  avatarUrl?: string | null
  /** The GitHub login of the person choosing. */
  viewerLogin?: string | null
  repositoryCount?: number | null
  /** Organizations left out until their installation grants the App's Members permission. */
  awaitingPermission?: string[]
}

/** What `GET /integrations/github/app/status` says about the one GitHub App of this installation. No secrets. */
export type GithubAppStatus = {
  configured: boolean
  /** `in_app` was created from Zentra; `server_settings` comes from the server's environment and cannot be replaced here. */
  source: 'in_app' | 'server_settings' | null
  appSlug: string | null
  appName: string | null
  appUrl: string | null
  target: { type: 'personal' | 'organization'; login: string } | null
  connectedAt: string | null
  installation: { connected: boolean; count: number }
  /** An owner of this workspace may start the connection. */
  canManage: boolean
  /** Only an owner of the workspace that connected the App may replace it. */
  canReplace: boolean
}

export type GithubAppTarget = 'personal' | 'organization'

export type StartGithubAppInput = { target: GithubAppTarget; organization?: string; confirmReplace?: boolean }

/** Api mode posts GitHub's App manifest from the browser; mock mode creates the App in place. */
export type StartGithubAppResult =
  | { kind: 'form'; postUrl: string; manifest: string }
  | { kind: 'connected'; status: GithubAppStatus }

/** Whether accounts other than the App's own can install it. "unknown" when GitHub did not say. */
export type AppVisibility = 'public' | 'private' | 'unknown'

export type ConnectOptions = { /** Go to GitHub's install page to add another account. */ newAccount?: boolean }

export type RepositoryIntegrationRepository = {
  /** Whether this server has a GitHub App set up. */
  getStatus(): Promise<{ configured: boolean }>
  getAppStatus(workspaceId: string): Promise<GithubAppStatus>
  getAppVisibility(refresh: boolean): Promise<AppVisibility>
  startAppManifest(workspaceId: string, input: StartGithubAppInput): Promise<StartGithubAppResult>
  connect(workspaceId: string, options?: ConnectOptions): Promise<ConnectResult>
  listPendingInstallations(workspaceId: string, token: string): Promise<PendingInstallation[]>
  linkInstallation(workspaceId: string, token: string, installationId: number): Promise<RepositoryConnection>
  listConnections(workspaceId: string): Promise<RepositoryConnection[]>
  sync(connectionId: string, workspaceId: string): Promise<RepositoryConnection>
  /** Replaces the linked set: repositories left out are unlinked and their imported pull requests removed. */
  setLinkedRepositories(connectionId: string, workspaceId: string, repositoryIds: string[]): Promise<RepositoryConnection>
  disconnect(connectionId: string, workspaceId: string): Promise<void>
  listReviewRequests(workspaceId: string, filters: ReviewRequestFilters): Promise<ReviewRequest[]>
  getReviewRequest(id: string, workspaceId: string, options?: { includeFiles?: boolean }): Promise<ReviewRequestDetail>
  listReviewRequestFiles(id: string, workspaceId: string): Promise<ChangedFile[]>
  /** Live from GitHub: checks, mergeability, and what the signed-in person may do. */
  getPullRequestStatus(id: string, workspaceId: string): Promise<PullRequestStatus>
  mergePullRequest(id: string, workspaceId: string, input: MergeInput): Promise<PullRequestStatus>
  closePullRequest(id: string, workspaceId: string): Promise<PullRequestStatus>
  reopenPullRequest(id: string, workspaceId: string): Promise<PullRequestStatus>
  /** Api mode sends the browser to GitHub; mock mode authorizes without leaving the app. */
  authorizeGithub(id: string, workspaceId: string): Promise<{ kind: 'redirect'; url: string } | { kind: 'linked' }>
  completeGithubLink(code: string, state: string): Promise<{ login: string }>
  unlinkGithub(): Promise<void>
}

export type ChecksState = 'success' | 'failure' | 'pending'
export type CheckStatus = 'queued' | 'in_progress' | 'success' | 'failure' | 'skipped' | 'cancelled' | 'neutral'
export type MergeMethod = 'merge' | 'squash' | 'rebase'
export type PullRequestAction = 'merge' | 'close' | 'reopen'

export type PullRequestCheck = {
  name: string
  /** The workflow, or the app that reported it. */
  source: string
  status: CheckStatus
  required: boolean
  startedAt: string | null
  completedAt: string | null
  url: string | null
  description: string
  /** Identifiers of a check run and its GitHub Actions job; null for commit statuses and other apps' jobs. */
  checkRunId: number | null
  workflowRunId: number | null
  jobId: number | null
  /** GitHub's own conclusion, such as "timed_out"; `status` is the simplified form. */
  conclusion: string | null
  /** The report the check published; long text is cut short. */
  output: { title: string; summary: string; text: string }
}

export type ActionAvailability = { allowed: boolean; reason: string | null }

export type PullRequestStatus = {
  state: ReviewRequestState
  isDraft: boolean
  headSha: string
  sourceBranch: string
  targetBranch: string
  mergeable: 'mergeable' | 'conflicting' | 'unknown'
  mergeState: string
  reviewDecision: 'approved' | 'changes_requested' | 'review_required' | null
  checksState: ChecksState | null
  checksTruncated: boolean
  checks: PullRequestCheck[]
  mergeMethods: MergeMethod[]
  mergeMessages: Record<'merge' | 'squash', { title: string; message: string }>
  /** The linked GitHub account that actions are performed as; null until authorized. */
  githubLogin: string | null
  actions: Record<PullRequestAction, ActionAvailability>
  permissions: { missing: string[]; grant: string[]; fixedBy: 'owner' | 'operator' | null; url: string | null; account: string }
  /** The imported copy was out of date and has just been refreshed. */
  stale: boolean
}

export type MergeInput = { method: MergeMethod; headSha: string; title?: string; message?: string }
