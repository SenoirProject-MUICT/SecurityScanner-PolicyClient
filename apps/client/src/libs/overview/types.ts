import type { RepositoryScannerStatus } from '@/libs/scanner/types'

/** Response shapes for `/api/v1/workspaces/{id}/overview` and `/overview/dates`. */
export type BucketUnit = 'hour' | 'day' | 'week' | 'month'
export type ScanVerdict = 'allow' | 'review' | 'block' | 'error' | 'nothing_to_scan'

export type SeverityTotals = {
  critical: number
  high: number
  medium: number
  low: number
  info: number
}

export type VerdictCounts = {
  allow: number
  review: number
  block: number
  error: number
  nothing_to_scan: number
}

export type ReviewWaitSample = {
  review_id: string
  repository_id: string
  repository_name: string
  pr_number: number | null
  pr_title: string | null
  suggested_severity: string | null
  started_at: string
}

export type ReviewsNeed = {
  count: number
  oldest_started_at: string | null
  oldest_days: number | null
  sample: ReviewWaitSample | null
}

export type ScannerNeedItem = {
  repository_id: string
  repository_name: string
  problem_code: string | null
}

export type ScannerNeed = {
  count: number
  items: ScannerNeedItem[]
}

export type PullRequestNeedItem = {
  merge_request_id: string
  scan_run_id: string
  repository_id: string
  repository_name: string
  pr_number: number
  pr_title: string
}

export type PullRequestNeed = {
  count: number
  items: PullRequestNeedItem[]
}

export type ApprovePolicyItem = {
  id: string
  name: string
  submitted_at: string
}

export type ApproveNeed = {
  count: number
  oldest_submitted_at: string | null
  oldest_days: number | null
  items: ApprovePolicyItem[]
}

export type EndingPolicyItem = {
  id: string
  name: string
  effective_until: string
}

export type EndingNeed = {
  count: number
  items: EndingPolicyItem[]
}

export type DraftPolicyItem = {
  id: string
  name: string
  updated_at: string
}

export type DraftNeed = {
  count: number
  items: DraftPolicyItem[]
}

export type InviteNeedItem = {
  id: string
  email: string | null
  created_at: string
  age_days: number
}

export type InviteNeed = {
  count: number
  items: InviteNeedItem[]
}

export type OverviewNeeds = {
  reviews: ReviewsNeed | null
  scanner: ScannerNeed
  blocked: PullRequestNeed
  failed: PullRequestNeed
  approve: ApproveNeed | null
  ending: EndingNeed
  drafts: DraftNeed | null
  invites: InviteNeed | null
}

export type ReviewAgeBuckets = {
  under_1_day: number
  days_1_to_2: number
  days_3_to_6: number
  days_7_or_more: number
}

export type ReviewsWaiting = {
  total: number
  oldest_started_at: string | null
  oldest_days: number | null
  buckets: ReviewAgeBuckets
}

export type OverviewRepository = {
  id: string
  name: string
  full_name: string
  html_url: string
  default_branch: string
  scanner: RepositoryScannerStatus
  open_pr_findings: SeverityTotals | null
}

export type OverviewNow = {
  generated_at: string
  workspace_started_at: string
  audit_started_at: string | null
  time_zone: string
  needs: OverviewNeeds
  reviews_waiting: ReviewsWaiting | null
  repositories: OverviewRepository[]
}

export type DateSpan = {
  from: string
  to: string
}

export type OverviewRangeInfo = {
  from: string
  to: string
  time_zone: string
  days: number
  unit: BucketUnit
  workspace_started_at: string
  workspace_started_date: string
  effective_from: string | null
  before_workspace_start: boolean
  cut_at_workspace_start: boolean
  previous: DateSpan | null
}

export type ScanBucket = {
  start: string
  end: string
  hour: number | null
  total: number
  counts: VerdictCounts
}

export type RecentScanItem = {
  id: string
  repository_id: string
  repository_name: string
  pr_number: number | null
  pr_title: string | null
  head_sha: string
  verdict: ScanVerdict
  completed_at: string
  finding_count_total: number | null
  severity_counts: Record<string, number>
}

export type PreviousScanTotals = {
  from: string
  to: string
  total: number
  counts: VerdictCounts
  untrusted_count: number
}

export type OverviewScans = {
  total: number
  counts: VerdictCounts
  untrusted_count: number
  buckets: ScanBucket[]
  recent: RecentScanItem[]
  previous: PreviousScanTotals | null
}

export type ImportantChangeItem = {
  id: string
  occurred_at: string
  action: string
  category: string
  actor_name: string
  target_type: string
  target_id: string | null
  target_label: string
  details: Record<string, unknown>
}

export type ImportantChangesBlock = {
  audit_started_at: string | null
  kept_since_date: string | null
  not_kept_in_range: boolean
  partially_kept: boolean
  items: ImportantChangeItem[]
}

export type PolicyChangeItem = {
  id: string
  policy_id: string
  policy_name: string
  policy_version: number
  action: string
  actor_name: string
  occurred_at: string
}

export type OverviewDates = {
  range: OverviewRangeInfo
  scans: OverviewScans
  important_changes: ImportantChangesBlock | null
  policy_changes: PolicyChangeItem[]
}

export type OverviewDatesQuery = {
  from: string
  to: string
  timeZone: string
}

export type OverviewService = {
  getNow(workspaceId: string, timeZone: string, signal?: AbortSignal): Promise<OverviewNow>
  getDates(workspaceId: string, query: OverviewDatesQuery, signal?: AbortSignal): Promise<OverviewDates>
}
