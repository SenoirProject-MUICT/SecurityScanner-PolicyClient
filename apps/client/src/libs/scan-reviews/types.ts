/** Mirrors the server's scan-review schemas (snake_case, as sent). */
export type ReviewDecision = 'safe' | 'risky'
export type ReviewSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical'
export type ReviewStatus = 'open' | 'completed' | 'superseded'

export type ScanReview = {
  id: string
  workspace_id: string
  repository_id: string
  pr_number: number | null
  scan_run_id: string
  decision_scan_run_id: string | null
  assignee_id: string | null
  suggested_severity: ReviewSeverity | null
  decision: ReviewDecision | null
  risk_type_keys: string[]
  severity: ReviewSeverity | null
  reason: string | null
  risk_type_version: number | null
  revision: number
  decided_by: string | null
  decided_at: string | null
  superseded_at: string | null
  created_at: string
  /** Where sending the decision to GitHub stands; null when nothing is sent. */
  github_state?: 'pending' | 'sent' | 'failed' | 'skipped' | null
  github_code?: string | null
  github_reason?: string | null
  github_url?: string | null
  github_updated_at?: string | null
  /** Kept once the pull request's copy is gone. */
  pr_title?: string | null
  /** Since when the review's repository is disconnected and it is read-only. */
  repository_disconnected_at?: string | null
}

export type ScanReviewEventKind = 'assigned' | 'taken' | 'reassigned' | 'carried_over' | 'superseded' | 'completed' | 'edited' | 'resent'
export type ScanReviewEvent = {
  id: number
  review_id: string
  scan_run_id: string | null
  actor_id: string | null
  kind: ScanReviewEventKind
  details: Record<string, unknown>
  created_at: string
}

export type ReviewDecisionInput = {
  decision: ReviewDecision
  risk_type_keys: string[]
  severity: ReviewSeverity
  reason: string
  revision: number
  /** The scan on screen: the server refuses the save when the review has moved to a newer one. */
  scan_run_id: string
}

export type RiskType = { key: string; name: string; definition: string; custom: boolean; removed_at: string | null }
export type RiskTypeCatalogue = { version: number; types: RiskType[] }
export type RiskTypeInput = { key: string; name: string; definition: string }

export type ScanRun = {
  id: string
  repository_id: string
  pr_number: number | null
  head_sha: string
  verdict: 'allow' | 'review' | 'block' | 'error' | 'nothing_to_scan' | null
  reasons: string[]
  severity_counts: Record<string, number>
  finding_count_total: number | null
  findings_truncated: boolean
  scanner_version: string | null
  completed_at: string | null
}

export type ScanFinding = {
  path: string
  line_start: number
  line_end: number
  rule_id: string
  severity: string
  level: string | null
  message: string
  evidence: string | null
  truncated: boolean
}

/** Every review that could be read; `complete` is false if reading stopped early. */
export type ReviewPage = { reviews: ScanReview[]; complete: boolean }
export type ScanLookup = { run: ScanRun | null; complete: boolean }

export type ReviewFileStatus = 'verified' | 'changed' | 'missing' | 'too_large' | 'not_text' | 'unavailable'
/** One scanned file read from GitHub for this request; text only when it matches the scanner's hash. */
export type ReviewFile = {
  path: string
  scan_run_id: string
  head_sha: string
  sha256: string
  status: ReviewFileStatus
  /** Invisible characters are already replaced by their code point, e.g. ⟨U+200B⟩. */
  content: string | null
  invisible_count: number
  hidden_text: string | null
  findings: Array<{ line_start: number; line_end: number; rule_id: string; severity: ReviewSeverity; message: string }>
}

export type ReviewListQuery = { status: ReviewStatus; offset?: number; limit?: number }

/** What the screens use; the API and the mock mode both implement it. */
/** Whether the signed-in person may mark a review safe, why not, and who else can. */
export type ReviewApproval = { allowed: boolean; reason: 'link_required' | 'own_pull_request' | 'author_unknown' | null; eligible_reviewer_ids: string[] }
export type ReviewSettings = { allow_self_approval: boolean }

export type ScanReviewRepository = {
  approval(workspaceId: string, reviewId: string): Promise<ReviewApproval>
  settings(workspaceId: string): Promise<ReviewSettings>
  saveSettings(workspaceId: string, settings: ReviewSettings): Promise<ReviewSettings>
  list(workspaceId: string, query: ReviewListQuery): Promise<ReviewPage>
  /** Totals counted by the server, so a tab can show one without loading its rows. */
  counts(workspaceId: string): Promise<{ completed: number }>
  get(workspaceId: string, reviewId: string): Promise<ScanReview>
  events(workspaceId: string, reviewId: string): Promise<ScanReviewEvent[]>
  take(workspaceId: string, reviewId: string): Promise<ScanReview>
  assign(workspaceId: string, reviewId: string, userId: string): Promise<ScanReview>
  saveDecision(workspaceId: string, reviewId: string, input: ReviewDecisionInput): Promise<ScanReview>
  /** Asks the server to send the recorded decision to GitHub again. */
  sendToGithub(workspaceId: string, reviewId: string): Promise<ScanReview>
  riskTypes(workspaceId: string): Promise<RiskTypeCatalogue>
  addRiskType(workspaceId: string, input: RiskTypeInput): Promise<RiskTypeCatalogue>
  removeRiskType(workspaceId: string, key: string): Promise<RiskTypeCatalogue>
  scanRun(workspaceId: string, repositoryId: string, scanRunId: string): Promise<ScanLookup>
  file(workspaceId: string, reviewId: string, path: string): Promise<ReviewFile>
  findings(workspaceId: string, scanRunId: string): Promise<ScanFinding[]>
}
