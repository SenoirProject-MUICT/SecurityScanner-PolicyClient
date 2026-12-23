/** Shapes of the scanner endpoints under /repositories/{id}/scanner (snake_case, as the API sends them). */
export type ScannerProblem = { code: string; fix: string; field?: string | null; links?: Record<string, string> }
export type ScannerRunSummary = { provider_run_id: number; run_attempt: number; completed_at: string | null; verdict: 'allow' | 'review' | 'block' | 'error' | 'nothing_to_scan' | null }
export type ScannerStatusKind = 'not_set_up' | 'detected_waiting' | 'active' | 'needs_attention'

export type RepositoryScannerStatus = {
  status: ScannerStatusKind
  checked_at: string | null
  default_branch: string | null
  workflow_path: string | null
  job_name: string | null
  pinned_sha: string | null
  scanner_version: string | null
  last_run: ScannerRunSummary | null
  problems: ScannerProblem[]
  /** The pull request workflow cannot read Zentra's decision: offer to update it. */
  workflow_outdated?: boolean
}

export type ScannerTrustChange = { enabled: boolean; changed_by: string | null; changed_by_name: string | null; changed_at: string }
export type ScannerVersion = { version: string; pinned_sha: string; is_default: boolean }

export type ScannerSettings = {
  workflow_path_override: string | null
  check_name: string | null
  artifact_name: string
  trust_default_branch_only: boolean
  trust_change: ScannerTrustChange | null
  versions: ScannerVersion[]
}

export type ScannerSettingsPatch = { workflow_path_override?: string | null; check_name?: string | null; trust_default_branch_only?: boolean }

export type ScannerStepState = 'passed' | 'failed' | 'pending' | 'skipped'
export type ScannerConnectionStep = { key: string; state: ScannerStepState; detail: string; problem: ScannerProblem | null }
/** `retry_after` is the response's Retry-After header (seconds), set when the server returned a cached result. */
export type ScannerConnectionResult = { checked_at: string; steps: ScannerConnectionStep[]; retry_after?: number | null }

/** The repository the scanner calls are about; the name only matters to mock mode. */
export type ScannerRepository = { id: string; name: string }

export type ScannerService = {
  getStatus(workspaceId: string, repository: ScannerRepository): Promise<RepositoryScannerStatus>
  getSettings(workspaceId: string, repository: ScannerRepository): Promise<ScannerSettings>
  updateSettings(workspaceId: string, repository: ScannerRepository, patch: ScannerSettingsPatch): Promise<ScannerSettings>
  testConnection(workspaceId: string, repository: ScannerRepository): Promise<ScannerConnectionResult>
}
