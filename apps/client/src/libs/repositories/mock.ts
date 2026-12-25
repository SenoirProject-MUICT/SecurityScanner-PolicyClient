import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { keepMockDisconnected, restoreMockDisconnected } from '@/libs/disconnected-history/mock-disconnect'
import { getMockWorkspaceAccess } from '@/libs/workspaces/mock'
import { buildMockRepositories, buildMockRequests, mockAccount, repositoryId } from './mock-fixtures'
import { buildMockStatus } from './mock-status'
import { ApiError } from '@/libs/api/client'
import type { PlatformGithubInfo, PlatformGithubManifestInput, PlatformGithubManifestResult } from '@/libs/platform/types'
import type { AppVisibility, ConnectedRepository, GithubAppStatus, PullRequestStatus, RepositoryConnection, RepositoryIntegrationRepository, ReviewRequest, ReviewRequestDetail, ReviewRequestState } from './types'

const storageKey = 'policy-desk.repositories.v2'
const FAILING_REPOSITORY_INDEX = 2
const linkKey = 'policy-desk.github-link'
const appKey = 'policy-desk.github-app.v1'
const failureMessage = 'GitHub denied access (403). The app lost permission to this repository. Re-open the GitHub App settings and grant access again, then sync.'

type MockWorkspaceRecord = { connection: RepositoryConnection; requests: ReviewRequestDetail[]; syncCount: number
  /** Further accounts of a workspace that connected them before the one-account rule. Only a test seeds these. */
  others?: MockWorkspaceRecord[] }
type MockStore = Record<string, MockWorkspaceRecord>

export const mockRepositoryIntegration: RepositoryIntegrationRepository = {
  async listConnections(workspaceId) {
    await simulateMockLoading()
    failMockRequest('repository-connections')
    const record = readStore()[workspaceId]
    if (record && !record.connection.lastSyncedAt && Date.now() - Date.parse(record.connection.connectedAt) > MOCK_IMPORT_MS) {
      record.connection.lastSyncedAt = new Date().toISOString()
      writeStore({ ...readStore(), [workspaceId]: record })
    }
    return accountsOf(record).map(withOpenCounts)
  },
  async getStatus() {
    return { configured: window.sessionStorage.getItem('mock-github-app') !== 'none' }
  },
  async getAppStatus(workspaceId) {
    await simulateMockLoading()
    failOnRequest()
    return appStatusOf(workspaceId)
  },
  async startAppManifest(workspaceId, input) {
    await simulateMockLoading()
    failOnRequest()
    requireAdmin(workspaceId)
    const organization = input.organization?.trim() ?? ''
    if (input.target === 'organization' && !organization) throw new ApiError('Enter the GitHub organization’s name.', 422)
    const app = readApp()
    if (app && !input.confirmReplace) throw new ApiError('GitHub is already connected. Confirm to replace the connected app.', 409)
    if (app && app.workspaceId !== workspaceId) throw new ApiError('Only an owner of the workspace that connected the GitHub App can replace it.', 403)
    const login = input.target === 'organization' ? organization : 'alex-morgan'
    writeApp({ ...defaultApp(workspaceId), appSlug: `zentra-${login}`, appName: `Zentra (${login})`, appUrl: `https://github.com/apps/zentra-${login}`, target: { type: input.target, login } })
    const store = readStore()
    const account = { accountLogin: login, accountType: input.target === 'organization' ? 'Organization' as const : 'User' as const, installationId: mockAccount.installationId, manageUrl: input.target === 'organization' ? `https://github.com/organizations/${login}/settings/installations/${mockAccount.installationId}` : `https://github.com/settings/installations/${mockAccount.installationId}` }
    const existing = store[workspaceId]
    if (existing) writeStore({ ...store, [workspaceId]: { ...existing, connection: { ...existing.connection, ...account } } })
    else writeStore({ ...store, [workspaceId]: buildRecord(workspaceId, account) })
    return { kind: 'connected', status: appStatusOf(workspaceId) }
  },
  // Mock mode never leaves the app, so there is no "already installed" choice to make.
  async listPendingInstallations(_workspaceId, token) {
    await simulateMockLoading()
    if (token !== MOCK_CHOICE_TOKEN) return []
    const waiting = window.localStorage.getItem('zentra.mock.github.awaitingPermission')
    return mockChoices().filter((choice) => choice.accountLogin !== waiting)
      .map(({ installationId, accountLogin, accountType }, index) => ({ installationId, accountLogin, accountType, viewerLogin: personalAccount.accountLogin, repositoryCount: buildMockRepositories('', '', accountLogin).length + index, awaitingPermission: waiting ? [waiting] : [] }))
  },
  async linkInstallation(workspaceId, token, installationId) {
    await simulateMockLoading('link-installation')
    const account = token === MOCK_CHOICE_TOKEN ? mockChoices().find((item) => item.installationId === installationId) : undefined
    if (!account) throw new Error('Use Connect GitHub in mock mode.')
    requireAdmin(workspaceId)
    const held = readStore()[workspaceId]?.connection.accountLogin
    if (held && held !== account.accountLogin) throw new ApiError(`This workspace is already connected to ${held}. Disconnect ${held} first, then connect ${account.accountLogin}.`, 409)
    const record = buildRecord(workspaceId, account)
    // A real first import takes a while: this one finishes a few seconds later.
    record.connection.lastSyncedAt = null
    writeStore({ ...readStore(), [workspaceId]: record })
    restoreMockDisconnected(workspaceId, record.connection.accountLogin)
    return withOpenCounts(record)
  },
  async getAppVisibility() {
    await simulateMockLoading()
    return mockVisibility()
  },
  async connect(workspaceId) {
    await simulateMockLoading()
    requireAdmin(workspaceId)
    const store = readStore()
    if (store[workspaceId]) throw new Error('GitHub is already connected to this workspace.')
    const record = buildRecord(workspaceId, mockAccount)
    if (!readApp()) writeApp(defaultApp(workspaceId))
    writeStore({ ...store, [workspaceId]: record })
    restoreMockDisconnected(workspaceId, record.connection.accountLogin)
    return { kind: 'connected', connection: withOpenCounts(record) }
  },
  async sync(connectionId, workspaceId) {
    await simulateMockLoading('sync')
    requireAdmin(workspaceId)
    const store = readStore()
    const record = findAccount(store[workspaceId], connectionId)
    const now = new Date().toISOString()
    const syncCount = record.syncCount + 1
    // Every other sync loses access to one repository, so the failed state and its recovery are both reachable.
    const shouldFail = syncCount % 2 === 1
    const failingId = repositoryId(connectionId, FAILING_REPOSITORY_INDEX)
    const repositories = record.connection.repositories.map((repository): ConnectedRepository => (
      !repository.isLinked ? repository
        : shouldFail && repository.id === failingId
          ? { ...repository, syncStatus: 'failed', syncError: failureMessage }
          : { ...repository, syncStatus: 'succeeded', syncError: null, lastSyncedAt: now }
    ))
    const requests = record.requests.map((request) => request.repositoryId === failingId && shouldFail ? request : { ...request, lastSyncedAt: now })
    const next: MockWorkspaceRecord = { connection: { ...record.connection, repositories, lastSyncedAt: now, syncError: null }, requests, syncCount }
    writeAccount(store, workspaceId, next)
    return withOpenCounts(next)
  },
  async setLinkedRepositories(connectionId, workspaceId, repositoryIds) {
    await simulateMockLoading()
    requireAdmin(workspaceId)
    const store = readStore()
    const record = findAccount(store[workspaceId], connectionId)
    const wanted = new Set(repositoryIds)
    if (repositoryIds.some((id) => !record.connection.repositories.some((repository) => repository.id === id))) {
      throw new Error('Some of these repositories are no longer available to the GitHub App. Refresh the page and try again.')
    }
    const now = new Date().toISOString()
    const repositories = record.connection.repositories.map((repository): ConnectedRepository => {
      if (wanted.has(repository.id) === repository.isLinked) return repository
      return wanted.has(repository.id)
        ? { ...repository, isLinked: true, syncStatus: 'succeeded', syncError: null, lastSyncedAt: now }
        : { ...repository, isLinked: false, syncStatus: 'idle', syncError: null, lastSyncedAt: null }
    })
    const requests = record.requests.filter((request) => wanted.has(request.repositoryId))
    const next: MockWorkspaceRecord = { ...record, connection: { ...record.connection, repositories }, requests }
    writeAccount(store, workspaceId, next)
    return withOpenCounts(next)
  },
  async disconnect(connectionId, workspaceId) {
    await simulateMockLoading()
    failMockRequest('disconnect')
    requireAdmin(workspaceId)
    const { [workspaceId]: record, ...rest } = readStore()
    const gone = findAccount(record, connectionId)
    const now = new Date().toISOString()
    keepMockDisconnected(workspaceId, gone.connection.repositories.filter((repository) => repository.isLinked).map((repository) => {
      const scans = gone.requests.filter((request) => request.repositoryId === repository.id).length
      return { id: repository.id, name: repository.name, full_name: repository.fullName, account_login: gone.connection.accountLogin, disconnected_at: now, disconnected_reason: 'account_disconnected', scan_count: scans, review_count: 0, open_review_count: 0 }
    }))
    const [primary, ...others] = accountsOf(record).filter((account) => account.connection.id !== connectionId)
    writeStore(primary ? { ...rest, [workspaceId]: { ...primary, others } } : rest)
  },
  async listReviewRequests(workspaceId, filters) {
    await simulateMockLoading()
    return requestsOf(workspaceId)
      .filter((request) => (!filters.repositoryId || request.repositoryId === filters.repositoryId) && (filters.state === 'all' || request.state === filters.state))
      .map(toSummary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  },
  async getReviewRequest(id, workspaceId, options) {
    await simulateMockLoading('review-request')
    const request = requestsOf(workspaceId).find((item) => item.id === id)
    if (!request) throw new Error('This pull request could not be found. It may have been removed when GitHub was disconnected.')
    return options?.includeFiles === false ? { ...request, files: [] } : request
  },
  async listReviewRequestFiles(id, workspaceId) {
    await simulateMockLoading('review-request-files')
    const request = requestsOf(workspaceId).find((item) => item.id === id)
    if (!request) throw new Error('This pull request could not be found. It may have been removed when GitHub was disconnected.')
    return request.files
  },
  async getPullRequestStatus(id, workspaceId) {
    await simulateMockLoading('pull-request-status')
    return statusOf(id, workspaceId)
  },
  mergePullRequest(id, workspaceId) {
    return changeState(id, workspaceId, 'merge', 'merged')
  },
  closePullRequest(id, workspaceId) {
    return changeState(id, workspaceId, 'close', 'closed')
  },
  reopenPullRequest(id, workspaceId) {
    return changeState(id, workspaceId, 'reopen', 'open')
  },
  async authorizeGithub() {
    await simulateMockLoading()
    window.localStorage.setItem(linkKey, 'mock-reviewer')
    return { kind: 'linked' }
  },
  async completeGithubLink() {
    return { login: 'mock-reviewer' }
  },
  async unlinkGithub() {
    window.localStorage.removeItem(linkKey)
  },
}

function statusOf(id: string, workspaceId: string): PullRequestStatus {
  const request = requestsOf(workspaceId).find((item) => item.id === id)
  if (!request) throw new Error('This pull request could not be found. Refresh the page and try again.')
  return buildMockStatus(request, window.localStorage.getItem(linkKey))
}

async function changeState(id: string, workspaceId: string, action: 'merge' | 'close' | 'reopen', state: ReviewRequestState): Promise<PullRequestStatus> {
  await simulateMockLoading()
  const availability = statusOf(id, workspaceId).actions[action]
  if (!availability.allowed) throw new Error(availability.reason ?? 'This is not possible right now.')
  const store = readStore()
  const record = accountsOf(store[workspaceId]).find((account) => account.requests.some((request) => request.id === id))!
  const now = new Date().toISOString()
  const requests = record.requests.map((request) => request.id !== id ? request : {
    ...request, state, updatedAt: now, closedAt: state === 'open' ? null : now, mergedAt: state === 'merged' ? now : null,
  })
  writeAccount(store, workspaceId, { ...record, requests })
  return statusOf(id, workspaceId)
}

function toSummary(detail: ReviewRequestDetail): ReviewRequest {
  const { files, ...summary } = detail
  void files
  return summary
}

function withOpenCounts(record: MockWorkspaceRecord): RepositoryConnection {
  const fallbacks = new Map(
    buildMockRepositories(record.connection.id, record.connection.lastSyncedAt ?? record.connection.connectedAt)
      .map((repository) => [repository.name, repository]),
  )
  return {
    ...record.connection,
    repositories: record.connection.repositories.map((repository) => {
      const fallback = fallbacks.get(repository.name)
      return {
        ...repository,
        description: repository.description !== undefined ? repository.description : (fallback?.description ?? null),
        language: repository.language !== undefined ? repository.language : (fallback?.language ?? null),
        starsCount: typeof repository.starsCount === 'number' && Number.isFinite(repository.starsCount) ? repository.starsCount : (fallback?.starsCount ?? 0),
        forksCount: typeof repository.forksCount === 'number' && Number.isFinite(repository.forksCount) ? repository.forksCount : (fallback?.forksCount ?? 0),
        visibility: repository.visibility ?? fallback?.visibility ?? (repository.isPrivate ? 'private' : 'public'),
        updatedAt: repository.updatedAt !== undefined ? repository.updatedAt : (fallback?.updatedAt ?? repository.lastSyncedAt ?? null),
        openRequestCount: record.requests.filter((request) => request.repositoryId === repository.id && request.state === 'open').length,
      }
    }),
  }
}

function accountsOf(record: MockWorkspaceRecord | undefined): MockWorkspaceRecord[] {
  return record ? [record, ...record.others ?? []] : []
}

function requestsOf(workspaceId: string) {
  return accountsOf(readStore()[workspaceId]).flatMap((account) => account.requests)
}

function findAccount(record: MockWorkspaceRecord | undefined, connectionId: string) {
  const account = accountsOf(record).find((item) => item.connection.id === connectionId)
  if (!account) throw new Error('This connection could not be found. Refresh the page and try again.')
  return account
}

function writeAccount(store: MockStore, workspaceId: string, next: MockWorkspaceRecord) {
  const [primary, ...others] = accountsOf(store[workspaceId]).map((account) => account.connection.id === next.connection.id ? next : account)
  writeStore({ ...store, [workspaceId]: { ...primary!, others } })
}

function requireAdmin(workspaceId: string) {
  const access = getMockWorkspaceAccess(workspaceId)
  if (!access.user || !access.role) throw new Error('You are not an active member of this workspace.')
  if (access.role !== 'owner') throw new Error('Only the owner of a workspace can connect GitHub or manage its repositories.')
}

function readStore(): MockStore {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as MockStore : {}
  } catch { return {} }
}

function writeStore(store: MockStore) {
  try { window.localStorage.setItem(storageKey, JSON.stringify(store)) }
  catch { throw new Error('Your browser could not save local data. Check its storage settings and try again.') }
}

type MockApp = { appName: string; appSlug: string; appUrl: string; target: { type: 'personal' | 'organization'; login: string }; connectedAt: string; workspaceId: string }
type MockAccount = Pick<RepositoryConnection, 'accountLogin' | 'accountType' | 'installationId' | 'manageUrl'>

const MOCK_IMPORT_MS = 8000

/** The mock's stand-in for GitHub's account choice (`?github=choose&token=mock-choose`). */
const MOCK_CHOICE_TOKEN = 'mock-choose'
const personalAccount: MockAccount = { accountLogin: 'ada-lovelace', accountType: 'User', installationId: 2002, manageUrl: 'https://github.com/settings/installations/2002' }

/** `zentra.mock.github.visibility` is what GitHub's anonymous check of the App would answer; public unless a test says otherwise. */
function mockVisibility(): AppVisibility {
  const value = window.localStorage.getItem('zentra.mock.github.visibility')
  return value === 'private' || value === 'unknown' ? value : 'public'
}

const organization = (accountLogin: string, installationId: number): MockAccount => ({ accountLogin, accountType: 'Organization', installationId, manageUrl: `https://github.com/organizations/${accountLogin}/settings/installations/${installationId}` })
const manyAccounts = [personalAccount, mockAccount, ...['payments-guild', 'the-extraordinarily-long-organisation-1', 'data-platform', 'mobile-team', 'infra-crew'].map((login, index) => organization(login, 3001 + index))]

/** `zentra.mock.github.accounts` is how many accounts GitHub offers: '0', '1', 'many', or two by default. */
const mockChoices = (): MockAccount[] => {
  const offered = window.localStorage.getItem('zentra.mock.github.accounts')
  if (offered === '0') return []
  if (offered === 'many') return manyAccounts
  // A private App can only be installed on the account it is registered under.
  return offered === '1' || mockVisibility() === 'private' ? [personalAccount] : [mockAccount, personalAccount]
}

function buildRecord(workspaceId: string, account: MockAccount): MockWorkspaceRecord {
  const now = new Date().toISOString()
  const connectionId = crypto.randomUUID()
  const connection: RepositoryConnection = {
    id: connectionId, workspaceId, provider: 'github', ...account, status: 'active', connectedAt: now, lastSyncedAt: now, syncError: null,
    repositories: buildMockRepositories(connectionId, now, account.accountLogin),
  }
  return { connection, requests: buildMockRequests(workspaceId, connectionId, now), syncCount: 0 }
}

function defaultApp(workspaceId: string): MockApp {
  return { appName: `Zentra (${mockAccount.accountLogin})`, appSlug: 'zentra-acme-labs', appUrl: 'https://github.com/apps/zentra-acme-labs', target: { type: 'organization', login: mockAccount.accountLogin }, connectedAt: new Date().toISOString(), workspaceId }
}

function readApp(): MockApp | null {
  try { return JSON.parse(window.localStorage.getItem(appKey) ?? 'null') as MockApp | null } catch { return null }
}

function writeApp(app: MockApp) {
  try { window.localStorage.setItem(appKey, JSON.stringify(app)) }
  catch { throw new Error('Your browser could not save local data. Check its storage settings and try again.') }
}

/** A test can make the GitHub App requests fail, like a server that cannot read or write its stored App. */
function failOnRequest() {
  let mode: string | null = null
  try { mode = window.sessionStorage.getItem('mock-github-app') } catch { /* no session storage */ }
  if (mode === 'unavailable') throw new ApiError('The connected GitHub App could not be read right now. Try again in a moment.', 503)
}

function appStatusOf(workspaceId: string): GithubAppStatus {
  const app = readApp()
  const access = getMockWorkspaceAccess(workspaceId)
  const canManage = access.role === 'owner'
  const count = accountsOf(readStore()[workspaceId]).length
  return {
    configured: Boolean(app), source: app ? 'in_app' : null,
    appSlug: app?.appSlug ?? null, appName: app?.appName ?? null, appUrl: app?.appUrl ?? null,
    target: app?.workspaceId === workspaceId ? app.target : null, connectedAt: app?.connectedAt ?? null,
    installation: { connected: count > 0, count }, canManage,
    canReplace: canManage && app?.workspaceId === workspaceId,
  }
}

/** Backend-free platform view of the same stored GitHub App the workspace Integrations page reads. */
export async function mockGetPlatformGithub(): Promise<PlatformGithubInfo> {
  await simulateMockLoading('platform-github')
  failOnRequest()
  const app = readApp()
  const checkedAt = new Date().toISOString()
  if (!app) return { connected: false, source: null, app: null, target: null, manageUrl: null, canReplace: false, checkError: null, checkedAt }
  return {
    connected: true, source: 'in_app',
    app: { name: app.appName, slug: app.appSlug, url: app.appUrl, createdAt: app.connectedAt },
    target: { login: app.target.login, type: app.target.type === 'organization' ? 'Organization' : 'User' },
    manageUrl: `https://github.com/settings/apps/${app.appSlug}/permissions`, canReplace: true, checkError: null, checkedAt,
  }
}

/** Creates or replaces the stored App without a workspace; each workspace then finishes with Continue on GitHub. */
export async function mockStartPlatformGithub(input: PlatformGithubManifestInput): Promise<PlatformGithubManifestResult> {
  await simulateMockLoading()
  failOnRequest()
  const organization = input.organization?.trim() ?? ''
  if (input.target === 'organization' && !organization) throw new ApiError('Enter the GitHub organization’s name.', 422)
  const app = readApp()
  if (app && !input.replace) throw new ApiError('GitHub is already connected. Confirm to replace the connected app.', 409)
  if (app && input.confirmSlug !== app.appSlug) throw new ApiError('Type the app’s name to confirm replacing it.', 422)
  const login = input.target === 'organization' ? organization : 'alex-morgan'
  writeApp({ appName: `Zentra (${login})`, appSlug: `zentra-${login}`, appUrl: `https://github.com/apps/zentra-${login}`, target: { type: input.target, login }, connectedAt: new Date().toISOString(), workspaceId: '' })
  if (input.replace) writeStore({})
  return { postUrl: '', manifest: null }
}
