import type { TFunction } from 'i18next'
import i18n from '@/libs/i18n/index.ts'
import type { RepositoryScannerStatus, ScannerProblem, ScannerStepState } from '@/libs/scanner'

export type ScannerTone = 'ok' | 'attention' | 'waiting' | 'none'

const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:scanner.${key}`, { ...(opts ?? {}), lng: i18n.language })

const reasons: Record<string, string> = {
  intent_key_missing: 'reasons.intentKeyMissing',
  record_upload_missing: 'reasons.recordUnreadable',
  record_unreadable: 'reasons.recordUnreadable',
  job_file_invalid: 'reasons.jobFileInvalid',
  scanner_action_unavailable: 'reasons.actionUnavailable',
  action_not_pinned: 'reasons.notPinned',
  shallow_checkout: 'reasons.shallow',
  app_access_lost: 'reasons.accessLost',
  workflow_missing: 'reasons.workflowMissing',
  workflow_only_on_branch: 'reasons.workflowOnBranch',
  base_changed: 'reasons.baseChanged',
  last_run_errored: 'reasons.lastRunErrored',
  skill_outside_scan_paths: 'reasons.outsidePaths',
}

/** The one line a repository row shows: what the scanner is doing and, if it is broken, why. */
export function rowStatus(status: RepositoryScannerStatus | 'checking' | 'failed', translate?: TFunction<'reviews'>): { label: string; tone: ScannerTone } {
  const trLocal = (key: string, opts?: Record<string, unknown>) =>
    translate
      ? (translate as unknown as (key: string, opts?: Record<string, unknown>) => string)(`scanner.${key}`, opts)
      : tr(key, opts)
  if (status === 'checking') return { label: trLocal('row.checking'), tone: 'none' }
  if (status === 'failed') return { label: trLocal('row.checkFailed'), tone: 'none' }
  switch (status.status) {
    case 'active': return { label: trLocal('row.active'), tone: 'ok' }
    case 'detected_waiting': return { label: trLocal('row.waiting'), tone: 'waiting' }
    case 'not_set_up': return { label: trLocal('row.none'), tone: 'none' }
    case 'needs_attention': {
      const reason = reasons[status.problems[0]?.code ?? '']
      return { label: reason ? trLocal('row.needsAttentionReason', { reason: trLocal(reason) }) : trLocal('row.needsAttention'), tone: 'attention' }
    }
  }
}

export function pageHeading(status: RepositoryScannerStatus): { title: string; sentence: string } {
  switch (status.status) {
    case 'active': return { title: tr('heading.activeTitle'), sentence: tr('heading.activeBody') }
    case 'detected_waiting': return { title: tr('heading.waitingTitle'), sentence: tr('heading.waitingBody') }
    case 'not_set_up': return { title: tr('heading.noneTitle'), sentence: tr('heading.noneBody') }
    case 'needs_attention': return { title: tr('heading.attentionTitle'), sentence: tr('heading.attentionBody') }
  }
}

const STEP_KEYS: Record<string, string> = {
  app_access: 'steps.appAccess',
  repository_linked: 'steps.repositoryLinked',
  workflow: 'steps.workflow',
  job_file: 'steps.jobFile',
  latest_run: 'steps.latestRun',
  annotations: 'steps.annotations',
  record: 'steps.record',
  intent_analysis: 'steps.intentAnalysis',
}

export const stepLabels: Record<string, string> = new Proxy({} as Record<string, string>, {
  get: (_target, property) => typeof property === 'string' ? (STEP_KEYS[property] ? tr(STEP_KEYS[property]) : undefined) : undefined,
  ownKeys: () => Object.keys(STEP_KEYS),
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})

const STATE_KEYS: Record<ScannerStepState, string> = { passed: 'stepState.passed', failed: 'stepState.failed', pending: 'stepState.pending', skipped: 'stepState.skipped' }

export const stepStateLabels: Record<ScannerStepState, string> = new Proxy({} as Record<ScannerStepState, string>, {
  get: (_target, property) => typeof property === 'string' && property in STATE_KEYS ? tr(STATE_KEYS[property as ScannerStepState]) : undefined,
  ownKeys: () => Object.keys(STATE_KEYS),
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})

/** What to tell people for a problem, in the product's words rather than the server's. */
export function problemText(problem: ScannerProblem): string {
  if (problem.code === 'intent_key_missing') return tr('problem.intentKey')
  return problem.fix
}

const LINK_KEYS: Record<string, string> = {
  typesafe: 'links.typesafe',
  actions_secrets: 'links.actionsSecrets',
  setup_pr: 'links.setupPr',
}

/** Buttons appear only where there is a real place to go; only GitHub and typesafe.ai links are followed. */
export function problemActions(problem: ScannerProblem): { key: string; label: string; href: string }[] {
  return Object.entries(problem.links ?? {})
    .filter(([key, href]) => LINK_KEYS[key] && /^https:\/\/(github\.com|typesafe\.ai)\//.test(href))
    .map(([key, href]) => ({ key, label: tr(LINK_KEYS[key]!), href }))
}
