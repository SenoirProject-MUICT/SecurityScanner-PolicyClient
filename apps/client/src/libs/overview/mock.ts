import { addDays, chartBucketForDays, dayStart, daysInRange, localDayKey } from '@/libs/dates'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import type { RepositoryScannerStatus } from '@/libs/scanner/types'
import type {
  ApproveNeed,
  BucketUnit,
  DraftNeed,
  EndingNeed,
  ImportantChangeItem,
  InviteNeed,
  OverviewRepository,
  OverviewService,
  PolicyChangeItem,
  PullRequestNeed,
  RecentScanItem,
  ReviewsNeed,
  ReviewsWaiting,
  ScanBucket,
  ScannerNeed,
  VerdictCounts,
} from './types'

const STORAGE_KEYS = {
  auth: 'policy-desk.mock-auth.v1',
  workspaces: 'policy-desk.mock-workspaces.v1',
  policies: 'policy-desk.policies.v2',
  repositories: 'policy-desk.repositories.v2',
} as const

type StoredWorkspace = { id: string; name: string; createdAt?: string; policyReviewEnabled?: boolean }
type StoredMember = { id: string; workspaceId: string; userId: string | null; email: string; name: string; role: 'owner' | 'security_admin' | 'reviewer'; status: string; createdAt?: string }
type StoredPolicy = { id: string; workspaceId: string; name: string; status: string; effectiveFrom?: string | null; effectiveUntil?: string | null; updatedAt: string; submittedAt?: string | null; createdBy?: string }
type StoredRepo = { id: string; name: string; fullName: string; htmlUrl?: string; url?: string; defaultBranch?: string; syncStatus?: string }
type StoredRequest = { id: string; repositoryId: string; repositoryFullName?: string; number: number; title: string; state?: string; checksState?: string | null; updatedAt?: string }

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function getScenario(): string | null {
  try {
    return window.sessionStorage.getItem('mock-scenario:overview')
  } catch {
    return null
  }
}

function currentUserRole(workspaceId: string): { role: 'owner' | 'security_admin' | 'reviewer'; workspace: StoredWorkspace | null; members: StoredMember[] } {
  const auth = readJson<{ user?: { id?: string } } | null>(STORAGE_KEYS.auth, null)
  const userId = auth?.user?.id ?? 'mock-e2e-admin'
  const store = readJson<{ workspaces?: StoredWorkspace[]; members?: StoredMember[] }>(STORAGE_KEYS.workspaces, {})
  const workspace = store.workspaces?.find((item) => item.id === workspaceId) ?? null
  const members = (store.members ?? []).filter((item) => item.workspaceId === workspaceId)
  const membership = members.find((item) => item.userId === userId)
  return { role: membership?.role ?? 'owner', workspace, members }
}

function readRepos(workspaceId: string): { repos: StoredRepo[]; requests: StoredRequest[] } {
  const store = readJson<Record<string, { connection?: { repositories?: StoredRepo[]; syncError?: string | null }; requests?: StoredRequest[] }>>(STORAGE_KEYS.repositories, {})
  const entry = store[workspaceId]
  return {
    repos: entry?.connection?.repositories ?? [],
    requests: (entry?.requests ?? []).filter((item) => (item.state ?? 'open') === 'open'),
  }
}

function readPolicies(workspaceId: string): StoredPolicy[] {
  return readJson<StoredPolicy[]>(STORAGE_KEYS.policies, []).filter((item) => item.workspaceId === workspaceId)
}

function emptyCounts(): VerdictCounts {
  return { allow: 0, review: 0, block: 0, error: 0, nothing_to_scan: 0 }
}

function addCounts(target: VerdictCounts, source: VerdictCounts) {
  target.allow += source.allow
  target.review += source.review
  target.block += source.block
  target.error += source.error
  target.nothing_to_scan += source.nothing_to_scan
}

function totalCounts(counts: VerdictCounts): number {
  return counts.allow + counts.review + counts.block + counts.error
}

function scannerStatus(status: RepositoryScannerStatus['status'], problemCode?: string): RepositoryScannerStatus {
  return {
    status,
    checked_at: status === 'not_set_up' ? null : new Date(Date.now() - 12 * 60_000).toISOString(),
    default_branch: 'main',
    workflow_path: status === 'not_set_up' ? null : '.github/workflows/skillscan.yml',
    job_name: status === 'not_set_up' ? null : 'scan',
    pinned_sha: status === 'not_set_up' ? null : 'a1b2c3d4e5f6',
    scanner_version: status === 'not_set_up' ? null : '1.4.0',
    last_run: status === 'active' || status === 'needs_attention'
      ? { provider_run_id: 101, run_attempt: 1, completed_at: new Date(Date.now() - 35 * 60_000).toISOString(), verdict: status === 'needs_attention' ? 'error' : 'allow' }
      : null,
    problems: problemCode ? [{ code: problemCode, fix: 'Add TYPESAFE_API_KEY in Actions secrets.' }] : [],
  }
}

function hashNumber(seed: string): number {
  let value = 0
  for (let index = 0; index < seed.length; index += 1) {
    value = (value * 31 + seed.charCodeAt(index)) % 10_000
  }
  return value
}

function generateBucketKeys(from: string, to: string, unit: BucketUnit): Array<{ start: string; end: string; hour: number | null }> {
  if (unit === 'hour') {
    return Array.from({ length: 24 }, (_, hour) => ({
      start: `${from}T${String(hour).padStart(2, '0')}:00`,
      end: `${from}T${String(hour).padStart(2, '0')}:59`,
      hour,
    }))
  }
  const buckets: Array<{ start: string; end: string; hour: number | null }> = []
  let cursor = from
  while (cursor <= to) {
    if (unit === 'day') {
      buckets.push({ start: cursor, end: cursor, hour: null })
      cursor = addDays(cursor, 1)
    } else if (unit === 'week') {
      const startDate = dayStart(cursor)!
      const dayOfWeek = (startDate.getDay() + 6) % 7 // Monday = 0
      const candidateEnd = addDays(cursor, 6 - dayOfWeek)
      const end = candidateEnd > to ? to : candidateEnd
      buckets.push({ start: cursor, end, hour: null })
      cursor = addDays(end, 1)
    } else {
      const d = dayStart(cursor)!
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0)
      const lastKey = localDayKey(lastDay)
      const end = lastKey > to ? to : lastKey
      buckets.push({ start: cursor, end, hour: null })
      cursor = addDays(end, 1)
    }
  }
  return buckets
}

function buildBuckets(from: string, to: string, unit: BucketUnit, scale = 1): ScanBucket[] {
  return generateBucketKeys(from, to, unit).map((slot, index) => {
    const h = hashNumber(`${slot.start}-${index}`)
    const mult = unit === 'hour' ? (slot.hour !== null && slot.hour >= 9 && slot.hour <= 18 ? 1 : 0.25)
      : unit === 'week' ? 4
        : unit === 'month' ? 14
          : 1
    const rawAllow = Math.max(0, Math.round(((h % 4) + 1) * mult * scale))
    const rawReview = Math.max(0, Math.round(((h % 3) === 0 ? 1 : 0) * mult * scale))
    const rawBlock = Math.max(0, Math.round(((h % 5) === 0 ? 1 : 0) * mult * scale))
    const rawError = Math.max(0, Math.round(((h % 11) === 0 ? 1 : 0) * mult * scale))
    const counts: VerdictCounts = {
      allow: rawAllow,
      review: rawReview,
      block: rawBlock,
      error: rawError,
      nothing_to_scan: 0,
    }
    return {
      ...slot,
      total: totalCounts(counts),
      counts,
    }
  })
}

export const mockOverviewService: OverviewService = {
  async getNow(workspaceId, timeZone) {
    await simulateMockLoading('overview-now')
    failMockRequest('overview-now')

    const scenario = getScenario()
    const { role, workspace, members } = currentUserRole(workspaceId)
    const isAdmin = role === 'owner' || role === 'security_admin'
    const isOwner = role === 'owner'
    const reviewEnabled = workspace?.policyReviewEnabled !== false
    const now = new Date()
    const todayKey = localDayKey(now)
    const weekEndKey = addDays(todayKey, 7)

    const policies = readPolicies(workspaceId)
    const { repos, requests } = readRepos(workspaceId)
    const startedAt = scenario === 'few'
      ? new Date(now.getTime() - 2 * 86_400_000).toISOString()
      : scenario === 'before-start'
        ? '2026-03-12T00:00:00.000Z'
        : scenario === null
          ? new Date(now.getTime() - 400 * 86_400_000).toISOString()
          : workspace?.createdAt ?? new Date(now.getTime() - 400 * 86_400_000).toISOString()

    // Base policy-derived needs
    const pendingPolicies = reviewEnabled ? policies.filter((item) => item.status === 'pending') : []
    const draftPolicies = policies.filter((item) => item.status === 'draft')
    const endingPolicies = policies.filter(
      (item) => item.status !== 'inactive' && item.status !== 'rejected' && item.effectiveUntil && item.effectiveUntil >= todayKey && item.effectiveUntil <= weekEndKey,
    )
    const invitedMembers = members.filter((item) => item.status === 'invited')

    const approve: ApproveNeed | null = isAdmin && reviewEnabled
      ? {
        count: pendingPolicies.length,
        oldest_submitted_at: pendingPolicies[0]?.submittedAt ?? pendingPolicies[0]?.updatedAt ?? null,
        oldest_days: pendingPolicies.length > 0 ? 2 : null,
        items: pendingPolicies.slice(0, 2).map((item) => ({ id: item.id, name: item.name, submitted_at: item.submittedAt ?? item.updatedAt })),
      }
      : null

    const drafts: DraftNeed | null = isAdmin
      ? {
        count: draftPolicies.length,
        items: draftPolicies.slice(0, 2).map((item) => ({ id: item.id, name: item.name, updated_at: item.updatedAt })),
      }
      : null

    const invites: InviteNeed | null = isOwner
      ? {
        count: invitedMembers.length,
        items: invitedMembers.slice(0, 2).map((item, idx) => ({
          id: item.id,
          email: item.email,
          created_at: item.createdAt ?? new Date(now.getTime() - (idx === 0 ? 9 : 2) * 86_400_000).toISOString(),
          age_days: idx === 0 ? 9 : 2,
        })),
      }
      : null

    const ending: EndingNeed = {
      count: endingPolicies.length,
      items: endingPolicies.slice(0, 2).map((item) => ({
        id: item.id,
        name: item.name,
        effective_until: item.effectiveUntil!,
      })),
    }

    if (scenario === 'calm') {
      const calmRepos: OverviewRepository[] = repos.slice(0, 5).map((repo) => ({
        id: repo.id,
        name: repo.name,
        full_name: repo.fullName,
        html_url: repo.htmlUrl ?? repo.url ?? `https://github.com/${repo.fullName}`,
        default_branch: repo.defaultBranch ?? 'main',
        scanner: scannerStatus('active'),
        open_pr_findings: { critical: 0, high: 0, medium: 1, low: 1, info: 0 },
      }))
      return {
        generated_at: now.toISOString(),
        workspace_started_at: startedAt,
        audit_started_at: isAdmin ? '2026-10-05T00:00:00.000Z' : null,
        time_zone: timeZone,
        needs: {
          reviews: isAdmin ? { count: 0, oldest_started_at: null, oldest_days: null, sample: null } : null,
          scanner: { count: 0, items: [] },
          blocked: { count: 0, items: [] },
          failed: { count: 0, items: [] },
          approve: isAdmin ? { count: 0, oldest_submitted_at: null, oldest_days: null, items: [] } : null,
          ending: { count: 0, items: [] },
          drafts: isAdmin ? { count: 0, items: [] } : null,
          invites: isOwner ? { count: 0, items: [] } : null,
        },
        reviews_waiting: isAdmin ? { total: 0, oldest_started_at: null, oldest_days: null, buckets: { under_1_day: 0, days_1_to_2: 0, days_3_to_6: 0, days_7_or_more: 0 } } : null,
        repositories: calmRepos,
      }
    }

    if (scenario === 'busy') {
      const baseRepos = [
        { id: 'busy-repo-1', name: 'customer-support-knowledge-and-skills-europe', full_name: 'northwind/customer-support-knowledge-and-skills-europe', status: 'active' as const, findings: { critical: 6, high: 18, medium: 31, low: 22, info: 0 } },
        { id: 'busy-repo-2', name: 'support-skills', full_name: 'northwind/support-skills', status: 'active' as const, findings: { critical: 3, high: 14, medium: 20, low: 16, info: 0 } },
        { id: 'busy-repo-3', name: 'hr-assistant', full_name: 'northwind/hr-assistant', status: 'needs_attention' as const, problem: 'intent_key_missing', findings: { critical: 2, high: 9, medium: 17, low: 8, info: 0 } },
        { id: 'busy-repo-4', name: 'kb-articles', full_name: 'northwind/kb-articles', status: 'needs_attention' as const, problem: 'last_run_errored', findings: { critical: 0, high: 8, medium: 12, low: 9, info: 0 } },
        { id: 'busy-repo-5', name: 'store-locator', full_name: 'northwind/store-locator', status: 'not_set_up' as const, findings: null },
      ]
      const repositories: OverviewRepository[] = [
        ...baseRepos.map((item) => ({
          id: item.id,
          name: item.name,
          full_name: item.full_name,
          html_url: `https://github.com/${item.full_name}`,
          default_branch: 'main',
          scanner: scannerStatus(item.status, item.problem),
          open_pr_findings: item.findings,
        })),
        ...Array.from({ length: 41 }, (_, idx) => ({
          id: `busy-extra-${idx + 6}`,
          name: `service-${idx + 6}`,
          full_name: `northwind/service-${idx + 6}`,
          html_url: `https://github.com/northwind/service-${idx + 6}`,
          default_branch: 'main',
          scanner: scannerStatus(idx < 4 ? 'needs_attention' : 'active', idx < 4 ? 'intent_key_missing' : undefined),
          open_pr_findings: { critical: 0, high: 1, medium: 2, low: 1, info: 0 },
        })),
      ]
      return {
        generated_at: now.toISOString(),
        workspace_started_at: startedAt,
        audit_started_at: isAdmin ? '2026-01-01T00:00:00.000Z' : null,
        time_zone: timeZone,
        needs: {
          reviews: isAdmin ? {
            count: 128,
            oldest_started_at: new Date(now.getTime() - 26 * 86_400_000).toISOString(),
            oldest_days: 26,
            sample: {
              review_id: 'rev-busy-1',
              repository_id: 'busy-repo-1',
              repository_name: 'customer-support-knowledge-and-skills-europe',
              pr_number: 1204,
              pr_title: 'Update escalation guide',
              suggested_severity: 'critical',
              started_at: new Date(now.getTime() - 26 * 86_400_000).toISOString(),
            },
          } : null,
          scanner: {
            count: 6,
            items: [
              { repository_id: 'busy-repo-3', repository_name: 'hr-assistant', problem_code: 'intent_key_missing' },
              { repository_id: 'busy-repo-4', repository_name: 'kb-articles', problem_code: 'last_run_errored' },
            ],
          },
          blocked: {
            count: 41,
            items: [
              { merge_request_id: 'mr-209', scan_run_id: 'run-209', repository_id: 'busy-repo-2', repository_name: 'support-skills', pr_number: 209, pr_title: 'Refund prompt update' },
              { merge_request_id: 'mr-57', scan_run_id: 'run-57', repository_id: 'busy-repo-3', repository_name: 'hr-assistant', pr_number: 57, pr_title: 'Leave policy reply' },
            ],
          },
          failed: {
            count: 2,
            items: [
              { merge_request_id: 'mr-88', scan_run_id: 'run-88', repository_id: 'busy-repo-4', repository_name: 'kb-articles', pr_number: 88, pr_title: 'Shorten greeting' },
            ],
          },
          approve: isAdmin ? { count: 4, oldest_submitted_at: new Date(now.getTime() - 5 * 86_400_000).toISOString(), oldest_days: 5, items: [{ id: 'p-1', name: 'Customer refunds over $500', submitted_at: now.toISOString() }] } : null,
          ending: { count: 3, items: [{ id: 'p-2', name: 'Holiday returns', effective_until: addDays(todayKey, 3) }] },
          drafts: isAdmin ? { count: 14, items: [{ id: 'p-3', name: 'Contractor access rules', updated_at: now.toISOString() }] } : null,
          invites: isOwner ? { count: 3, items: [{ id: 'inv-1', email: 'lena@northwind.example', created_at: now.toISOString(), age_days: 9 }] } : null,
        },
        reviews_waiting: isAdmin ? {
          total: 128,
          oldest_started_at: new Date(now.getTime() - 26 * 86_400_000).toISOString(),
          oldest_days: 26,
          buckets: { under_1_day: 12, days_1_to_2: 31, days_3_to_6: 38, days_7_or_more: 47 },
        } : null,
        repositories,
      }
    }

    if (scenario === 'few') {
      const repositories: OverviewRepository[] = [
        {
          id: repos[0]?.id ?? 'repo-few-1',
          name: 'store-locator',
          full_name: 'acme/store-locator',
          html_url: 'https://github.com/acme/store-locator',
          default_branch: 'main',
          scanner: scannerStatus('active'),
          open_pr_findings: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
        },
        {
          id: repos[1]?.id ?? 'repo-few-2',
          name: 'refunds-agent',
          full_name: 'acme/refunds-agent',
          html_url: 'https://github.com/acme/refunds-agent',
          default_branch: 'main',
          scanner: scannerStatus('detected_waiting'),
          open_pr_findings: null,
        },
      ]
      return {
        generated_at: now.toISOString(),
        workspace_started_at: startedAt,
        audit_started_at: isAdmin ? startedAt : null,
        time_zone: timeZone,
        needs: {
          reviews: isAdmin ? {
            count: 1,
            oldest_started_at: new Date(now.getTime() - 5 * 3600_000).toISOString(),
            oldest_days: 0,
            sample: {
              review_id: 'rev-few-1',
              repository_id: repositories[0].id,
              repository_name: 'store-locator',
              pr_number: 11,
              pr_title: 'Add a returns skill',
              suggested_severity: 'medium',
              started_at: new Date(now.getTime() - 5 * 3600_000).toISOString(),
            },
          } : null,
          scanner: { count: 0, items: [] },
          blocked: { count: 0, items: [] },
          failed: { count: 0, items: [] },
          approve: isAdmin ? { count: 0, oldest_submitted_at: null, oldest_days: null, items: [] } : null,
          ending: { count: 0, items: [] },
          drafts: isAdmin ? { count: 1, items: [{ id: 'p-draft-1', name: 'Contractor access rules', updated_at: now.toISOString() }] } : null,
          invites: isOwner ? { count: 0, items: [] } : null,
        },
        reviews_waiting: isAdmin ? {
          total: 1,
          oldest_started_at: new Date(now.getTime() - 5 * 3600_000).toISOString(),
          oldest_days: 0,
          buckets: { under_1_day: 1, days_1_to_2: 0, days_3_to_6: 0, days_7_or_more: 0 },
        } : null,
        repositories,
      }
    }

    if (scenario === 'no-github' || repos.length === 0) {
      return {
        generated_at: now.toISOString(),
        workspace_started_at: startedAt,
        audit_started_at: isAdmin ? startedAt : null,
        time_zone: timeZone,
        needs: {
          reviews: isAdmin ? { count: 0, oldest_started_at: null, oldest_days: null, sample: null } : null,
          scanner: { count: 0, items: [] },
          blocked: { count: 0, items: [] },
          failed: { count: 0, items: [] },
          approve,
          ending,
          drafts,
          invites,
        },
        reviews_waiting: isAdmin ? { total: 0, oldest_started_at: null, oldest_days: null, buckets: { under_1_day: 0, days_1_to_2: 0, days_3_to_6: 0, days_7_or_more: 0 } } : null,
        repositories: [],
      }
    }

    if (scenario === 'no-scans') {
      const noScanRepos: OverviewRepository[] = repos.map((repo) => ({
        id: repo.id,
        name: repo.name,
        full_name: repo.fullName,
        html_url: repo.htmlUrl ?? repo.url ?? `https://github.com/${repo.fullName}`,
        default_branch: repo.defaultBranch ?? 'main',
        scanner: scannerStatus('not_set_up'),
        open_pr_findings: null,
      }))
      return {
        generated_at: now.toISOString(),
        workspace_started_at: startedAt,
        audit_started_at: isAdmin ? startedAt : null,
        time_zone: timeZone,
        needs: {
          reviews: isAdmin ? { count: 0, oldest_started_at: null, oldest_days: null, sample: null } : null,
          scanner: { count: 0, items: [] },
          blocked: { count: 0, items: [] },
          failed: { count: 0, items: [] },
          approve,
          ending,
          drafts,
          invites,
        },
        reviews_waiting: isAdmin ? { total: 0, oldest_started_at: null, oldest_days: null, buckets: { under_1_day: 0, days_1_to_2: 0, days_3_to_6: 0, days_7_or_more: 0 } } : null,
        repositories: noScanRepos,
      }
    }

    // Default rich seed derived from localStorage repositories, policies, and members.
    const failingRequests = requests.filter((item) => item.checksState === 'failure')
    const repositories: OverviewRepository[] = repos.map((repo, index) => {
      const status: RepositoryScannerStatus['status'] =
        index === 1 ? 'needs_attention' : index === 3 ? 'not_set_up' : 'active'
      const findings = status === 'not_set_up'
        ? null
        : index === 0
          ? { critical: 1, high: 3, medium: 4, low: 2, info: 0 }
          : index === 1
            ? { critical: 0, high: 1, medium: 3, low: 1, info: 0 }
            : { critical: 0, high: 1, medium: 1, low: 0, info: 0 }
      return {
        id: repo.id,
        name: repo.name,
        full_name: repo.fullName,
        html_url: repo.htmlUrl ?? repo.url ?? `https://github.com/${repo.fullName}`,
        default_branch: repo.defaultBranch ?? 'main',
        scanner: scannerStatus(status, status === 'needs_attention' ? 'intent_key_missing' : undefined),
        open_pr_findings: findings,
      }
    })
    repositories.sort((a, b) => {
      const order: Record<string, number> = { needs_attention: 0, active: 1, detected_waiting: 2, not_set_up: 3 }
      return (order[a.scanner.status] ?? 9) - (order[b.scanner.status] ?? 9) || a.full_name.localeCompare(b.full_name)
    })

    const scannerItems = repositories
      .filter((repo) => repo.scanner.status === 'needs_attention')
      .map((repo) => ({
        repository_id: repo.id,
        repository_name: repo.name,
        problem_code: repo.scanner.problems[0]?.code ?? null,
      }))
    const scanner: ScannerNeed = { count: scannerItems.length, items: scannerItems.slice(0, 2) }

    const blockedItems = failingRequests.map((item) => {
      const repo = repos.find((r) => r.id === item.repositoryId)
      return {
        merge_request_id: item.id,
        scan_run_id: `mock-scan-${item.id}`,
        repository_id: item.repositoryId,
        repository_name: repo?.name ?? item.repositoryFullName?.split('/')[1] ?? 'repository',
        pr_number: item.number,
        pr_title: item.title,
      }
    })
    const blocked: PullRequestNeed = { count: blockedItems.length, items: blockedItems.slice(0, 2) }

    const firstRequest = requests[0]
    const firstRepo = repos.find((r) => r.id === firstRequest?.repositoryId) ?? repos[0]
    const failed: PullRequestNeed = firstRequest && firstRepo
      ? {
        count: 1,
        items: [{
          merge_request_id: firstRequest.id,
          scan_run_id: `mock-err-${firstRequest.id}`,
          repository_id: firstRepo.id,
          repository_name: firstRepo.name,
          pr_number: firstRequest.number,
          pr_title: firstRequest.title,
        }],
      }
      : { count: 0, items: [] }

    const reviews: ReviewsNeed | null = isAdmin
      ? {
        count: 5,
        oldest_started_at: new Date(now.getTime() - 3 * 86_400_000).toISOString(),
        oldest_days: 3,
        sample: firstRepo ? {
          review_id: 'mock-review-1',
          repository_id: firstRepo.id,
          repository_name: firstRepo.name,
          pr_number: firstRequest?.number ?? 214,
          pr_title: firstRequest?.title ?? 'Update support skills',
          suggested_severity: 'high',
          started_at: new Date(now.getTime() - 3 * 86_400_000).toISOString(),
        } : null,
      }
      : null

    const reviewsWaiting: ReviewsWaiting | null = isAdmin
      ? {
        total: 5,
        oldest_started_at: new Date(now.getTime() - 3 * 86_400_000).toISOString(),
        oldest_days: 3,
        buckets: { under_1_day: 1, days_1_to_2: 3, days_3_to_6: 1, days_7_or_more: 0 },
      }
      : null

    return {
      generated_at: now.toISOString(),
      workspace_started_at: startedAt,
      audit_started_at: isAdmin ? '2026-10-05T00:00:00.000Z' : null,
      time_zone: timeZone,
      needs: {
        reviews,
        scanner,
        blocked,
        failed,
        approve,
        ending,
        drafts,
        invites,
      },
      reviews_waiting: reviewsWaiting,
      repositories,
    }
  },

  async getDates(workspaceId, query) {
    await simulateMockLoading('overview-dates')
    failMockRequest('overview-dates')

    const scenario = getScenario()
    const { role, workspace } = currentUserRole(workspaceId)
    const isAdmin = role === 'owner' || role === 'security_admin'
    const now = new Date()
    const workspaceStartedDate = scenario === 'few'
      ? addDays(localDayKey(now), -2)
      : scenario === 'before-start'
        ? '2026-03-12'
        : scenario === null || scenario === 'retained-scans'
          ? addDays(localDayKey(now), -400)
          : workspace?.createdAt
            ? localDayKey(new Date(workspace.createdAt))
            : addDays(localDayKey(now), -400)

    const days = daysInRange(query.from, query.to) ?? 1
    const unit = chartBucketForDays(days)
    const beforeStart = query.to < workspaceStartedDate
    const cutAtStart = !beforeStart && query.from < workspaceStartedDate
    const effectiveFrom = beforeStart ? null : cutAtStart ? workspaceStartedDate : query.from

    const canHavePrevious = days > 1 && !beforeStart && !cutAtStart && addDays(query.from, -days) >= workspaceStartedDate
    const previousSpan = canHavePrevious ? { from: addDays(query.from, -days), to: addDays(query.from, -1) } : null

    const auditKeptDate = scenario === 'audit-not-kept'
      ? addDays(localDayKey(now), 2)
      : scenario === 'audit-partial'
        ? addDays(query.from, Math.max(1, Math.floor(days / 2)))
        : '2026-10-05'
    const notKeptInRange = beforeStart || query.to < auditKeptDate || scenario === 'audit-not-kept'
    const partiallyKept = !notKeptInRange && query.from < auditKeptDate

    const noScans = scenario === 'no-scans' || scenario === 'no-github' || scenario === 'no-scans-in-range' || scenario === 'advisory-only' || beforeStart
    const fewScans = scenario === 'few'
    const scale = scenario === 'busy' ? 4 : 1

    const buckets = noScans || fewScans || !effectiveFrom
      ? []
      : buildBuckets(effectiveFrom, query.to, unit, scale)

    const counts = emptyCounts()
    for (const bucket of buckets) addCounts(counts, bucket.counts)

    const recent: RecentScanItem[] = fewScans
      ? [
        { id: 'scan-1', repository_id: 'repo-few-1', repository_name: 'store-locator', pr_number: 12, pr_title: 'Fix opening hours', head_sha: 'abc1', verdict: 'allow', completed_at: new Date(now.getTime() - 3600_000).toISOString(), finding_count_total: 0, severity_counts: {} },
        { id: 'scan-2', repository_id: 'repo-few-1', repository_name: 'store-locator', pr_number: 11, pr_title: 'Add a returns skill', head_sha: 'abc2', verdict: 'review', completed_at: new Date(now.getTime() - 5 * 3600_000).toISOString(), finding_count_total: 1, severity_counts: { medium: 1 } },
        { id: 'scan-3', repository_id: 'repo-few-1', repository_name: 'store-locator', pr_number: 9, pr_title: 'First skills', head_sha: 'abc3', verdict: 'allow', completed_at: new Date(now.getTime() - 86_400_000).toISOString(), finding_count_total: 0, severity_counts: {} },
      ]
      : []

    const total = fewScans ? recent.length : totalCounts(counts)
    if (fewScans) {
      counts.allow = 2
      counts.review = 1
    }

    const previous = !noScans && !fewScans && previousSpan
      ? (() => {
        const prevBuckets = buildBuckets(previousSpan.from, previousSpan.to, unit, Math.max(0.5, scale * 0.85))
        const prevCounts = emptyCounts()
        for (const bucket of prevBuckets) addCounts(prevCounts, bucket.counts)
        return {
          from: previousSpan.from,
          to: previousSpan.to,
          total: totalCounts(prevCounts),
          counts: prevCounts,
          untrusted_count: 0,
        }
      })()
      : null

    const importantItems: ImportantChangeItem[] = notKeptInRange
      ? []
      : [
        { id: 'chg-1', occurred_at: new Date(now.getTime() - 2 * 3600_000).toISOString(), action: 'scanner.trust_changed', category: 'scanner', actor_name: 'Priya Shah', target_type: 'repository', target_id: 'repo-1', target_label: 'kb-articles', details: { after: { enabled: false } } },
        { id: 'chg-2', occurred_at: new Date(now.getTime() - 26 * 3600_000).toISOString(), action: 'member.role_changed', category: 'members', actor_name: 'Alex Morgan', target_type: 'member', target_id: 'm-1', target_label: 'Priya Shah', details: { after: { role: 'security_admin' } } },
        { id: 'chg-3', occurred_at: new Date(now.getTime() - 3 * 86_400_000).toISOString(), action: 'api_key.created', category: 'api_keys', actor_name: 'Priya Shah', target_type: 'api_key', target_id: 'k-1', target_label: 'Release pipeline', details: {} },
        { id: 'chg-4', occurred_at: new Date(now.getTime() - 5 * 86_400_000).toISOString(), action: 'github.repository_linked', category: 'github', actor_name: 'Alex Morgan', target_type: 'repository', target_id: 'repo-2', target_label: 'refunds-agent', details: {} },
      ]

    const policyChanges: PolicyChangeItem[] = beforeStart
      ? []
      : [
        { id: 'pc-1', policy_id: 'pol-1', policy_name: 'Customer refunds over $500', policy_version: 3, action: 'approved', actor_name: 'Priya Shah', occurred_at: new Date(now.getTime() - 4 * 3600_000).toISOString() },
        { id: 'pc-2', policy_id: 'pol-2', policy_name: 'Handling medical questions', policy_version: 2, action: 'reopened', actor_name: 'Sam Rivera', occurred_at: new Date(now.getTime() - 26 * 3600_000).toISOString() },
        { id: 'pc-3', policy_id: 'pol-3', policy_name: 'Old chat tone guide', policy_version: 1, action: 'deactivated', actor_name: 'Alex Morgan', occurred_at: new Date(now.getTime() - 3 * 86_400_000).toISOString() },
        { id: 'pc-4', policy_id: 'pol-4', policy_name: 'Pilot chatbot limits', policy_version: 1, action: 'submitted', actor_name: 'Sam Rivera', occurred_at: new Date(now.getTime() - 6 * 86_400_000).toISOString() },
      ]

    return {
      range: {
        from: query.from,
        to: query.to,
        time_zone: query.timeZone,
        days,
        unit,
        workspace_started_at: `${workspaceStartedDate}T00:00:00.000Z`,
        workspace_started_date: workspaceStartedDate,
        effective_from: effectiveFrom,
        before_workspace_start: beforeStart,
        cut_at_workspace_start: cutAtStart,
        previous: previousSpan,
      },
      scans: {
        total,
        counts,
        untrusted_count: scenario === 'untrusted' || scenario === 'advisory-only' ? 3 : 0,
        buckets,
        recent,
        previous,
      },
      important_changes: isAdmin
        ? {
          audit_started_at: `${auditKeptDate}T00:00:00.000Z`,
          kept_since_date: auditKeptDate,
          not_kept_in_range: notKeptInRange,
          partially_kept: partiallyKept,
          items: importantItems,
        }
        : null,
      policy_changes: policyChanges,
    }
  },
}
