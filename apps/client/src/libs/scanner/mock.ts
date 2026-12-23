import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import type { RepositoryScannerStatus, ScannerConnectionResult, ScannerConnectionStep, ScannerProblem, ScannerRepository, ScannerService, ScannerSettings, ScannerTrustChange } from './types'

const COOLDOWN_MS = 60_000
const key = (kind: string, repositoryId: string) => `policy-desk.scanner.${kind}.${repositoryId}`
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const keyProblem: ScannerProblem = {
  code: 'intent_key_missing',
  fix: 'Buy a TypeSafe key for Jev (a paid service) and add it as the TYPESAFE_API_KEY Actions secret.',
  links: { typesafe: 'https://typesafe.ai/', actions_secrets: 'https://github.com/acme-labs/payments-api/settings/secrets/actions' },
}

/** The sample repositories each tell a different story, so every state can be seen in mock mode. */
function scenarioOf(name: string): 'active' | 'attention' | 'none' {
  return name === 'policydesk-web' ? 'active' : name === 'payments-api' ? 'attention' : 'none'
}

function statusOf(repository: ScannerRepository): RepositoryScannerStatus {
  const status = sampleStatus(repository)
  if (!window.sessionStorage.getItem('e2e-scanner-old-workflow')) return status
  // Tests: whatever the repository's story, its workflow is the older one-job file.
  return { ...status, status: status.status === 'not_set_up' ? 'detected_waiting' : status.status, workflow_path: '.github/workflows/skillscan.yml', workflow_outdated: true }
}

function sampleStatus(repository: ScannerRepository): RepositoryScannerStatus {
  const scenario = scenarioOf(repository.name)
  const found = { default_branch: 'main', workflow_path: '.github/workflows/skillscan.yml', job_name: 'skillscan', pinned_sha: '9a01c7e', scanner_version: '1.3.2' }
  if (scenario === 'none') return { status: 'not_set_up', checked_at: ago(5), default_branch: 'main', workflow_path: null, job_name: null, pinned_sha: null, scanner_version: null, last_run: null, problems: [] }
  const last_run = { provider_run_id: 212, run_attempt: 1, completed_at: ago(scenario === 'active' ? 14 : 120), verdict: scenario === 'active' ? 'allow' as const : 'review' as const }
  if (scenario === 'active') return { status: 'active', checked_at: ago(2), ...found, last_run, problems: [] }
  return { status: 'needs_attention', checked_at: ago(2), ...found, last_run, problems: [keyProblem] }
}

function stepsOf(repository: ScannerRepository): ScannerConnectionStep[] {
  const passed = (stepKey: string, detail: string): ScannerConnectionStep => ({ key: stepKey, state: 'passed', detail, problem: null })
  const steps = [
    passed('app_access', 'The GitHub App can read this repository.'),
    passed('repository_linked', 'Linked to this workspace.'),
    passed('workflow', 'Scanner workflow found on main.'),
    passed('job_file', 'Root job.yml is valid.'),
    passed('latest_run', 'GitHub returned workflow run 212.'),
    passed('record', 'The scanner record is readable.'),
  ]
  if (scenarioOf(repository.name) === 'attention') return [...steps, { key: 'intent_analysis', state: 'failed', detail: keyProblem.fix, problem: keyProblem }]
  return [...steps, passed('intent_analysis', 'Jev intent analysis ran in the last scan.')]
}

function readJson<T>(storageKey: string): T | null {
  try { return JSON.parse(window.localStorage.getItem(storageKey) ?? 'null') as T | null } catch { return null }
}
const writeJson = (storageKey: string, value: unknown) => window.localStorage.setItem(storageKey, JSON.stringify(value))

function currentUserName() {
  return readJson<{ name: string }>('policy-desk.mock-auth.v1')?.name ?? 'Someone on your team'
}

function settingsOf(repository: ScannerRepository): ScannerSettings {
  const saved = readJson<Pick<ScannerSettings, 'workflow_path_override' | 'check_name' | 'trust_default_branch_only' | 'trust_change'>>(key('settings', repository.id))
  return {
    workflow_path_override: saved?.workflow_path_override ?? null,
    check_name: saved?.check_name ?? null,
    artifact_name: 'skillscan-record',
    trust_default_branch_only: saved?.trust_default_branch_only ?? true,
    trust_change: saved?.trust_change ?? null,
    versions: [
      { version: '1.4.0', pinned_sha: '4f5514d', is_default: true },
      { version: '1.3.2', pinned_sha: '9a01c7e', is_default: false },
    ],
  }
}

export const mockScanner: ScannerService = {
  async getStatus(_workspaceId, repository) {
    await simulateMockLoading('scanner-status')
    failMockRequest('scanner-status')
    return statusOf(repository)
  },
  async getSettings(_workspaceId, repository) {
    await simulateMockLoading()
    failMockRequest('scanner-status')
    return settingsOf(repository)
  },
  async updateSettings(_workspaceId, repository, patch) {
    await simulateMockLoading()
    const current = settingsOf(repository)
    let trust_change: ScannerTrustChange | null = current.trust_change
    if (patch.trust_default_branch_only !== undefined && patch.trust_default_branch_only !== current.trust_default_branch_only) {
      trust_change = { enabled: patch.trust_default_branch_only, changed_by: null, changed_by_name: currentUserName(), changed_at: new Date().toISOString() }
    }
    writeJson(key('settings', repository.id), {
      workflow_path_override: patch.workflow_path_override === undefined ? current.workflow_path_override : patch.workflow_path_override,
      check_name: patch.check_name === undefined ? current.check_name : patch.check_name,
      trust_default_branch_only: patch.trust_default_branch_only ?? current.trust_default_branch_only,
      trust_change,
    })
    return settingsOf(repository)
  },
  async testConnection(_workspaceId, repository) {
    await simulateMockLoading()
    // Like the server, a second test inside the cooldown gets the first result back, not a new probe.
    const last = readJson<ScannerConnectionResult>(key('probe', repository.id))
    if (last && Date.now() - Date.parse(last.checked_at) < COOLDOWN_MS) return { ...last, retry_after: Math.ceil((Date.parse(last.checked_at) + COOLDOWN_MS - Date.now()) / 1000) }
    const result = { checked_at: new Date().toISOString(), steps: stepsOf(repository) }
    writeJson(key('probe', repository.id), result)
    return result
  },
}
