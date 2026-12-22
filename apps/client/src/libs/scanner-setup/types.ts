/** Shapes of the scanner setup endpoints under /repositories/{id}/scanner/setup (snake_case, as the API sends them). */
export type SetupVersion = { version: string; pinned_sha: string; is_default: boolean }
export type SetupChoices = { version: string | null; skills: string[]; knowledge: string[]; mode: 'pr' }

export type GlobSuggestion = { glob: string; count: number; examples: string[]; is_default: boolean }
export type SetupSuggestions = {
  default_branch: string
  tree_truncated: boolean
  skills: GlobSuggestion[]
  knowledge: GlobSuggestion[]
  action_available: boolean
  unavailable_reason: string | null
}

export type GlobMatch = { glob: string; count: number; files: string[] }
export type SetupFile = { path: string; action: 'create' | 'update' | 'unchanged'; content: string; diff: string | null }
export type SetupPreview = {
  version: SetupVersion
  mode: 'pr' | 'full-scan'
  branch_base: string
  files: SetupFile[]
  skill_matches: GlobMatch[]
  knowledge_matches: GlobMatch[]
  skills_outside: string[]
  warnings: string[]
  key_notice: string
  key_url: string
}

export type SetupPullRequest = {
  number: number
  url: string
  branch: string
  state: 'open' | 'merged' | 'closed'
  version: string
  opened_by_name: string | null
  created_at: string
  reused: boolean
  key_url: string
}

export type ScannerSetupService = {
  listVersions(): Promise<SetupVersion[]>
  getCurrent(workspaceId: string, repository: SetupRepository): Promise<SetupPullRequest | null>
  getSuggestions(workspaceId: string, repository: SetupRepository): Promise<SetupSuggestions>
  preview(workspaceId: string, repository: SetupRepository, choices: SetupChoices): Promise<SetupPreview>
  open(workspaceId: string, repository: SetupRepository, choices: SetupChoices): Promise<SetupPullRequest>
}

/** The repository the calls are about; the name only matters to mock mode. */
export type SetupRepository = { id: string; name: string }

/** The answer a 409 gives when the pull request cannot be opened; `code` says which fix to show. */
export type SetupProblemCode = 'permission_missing' | 'workflow_search_limited' | 'workflow_name_taken' | 'github_refused' | 'setup_in_progress' | 'nothing_to_change' | 'scanner_not_available' | 'app_access_lost' | 'no_scanner_version'
