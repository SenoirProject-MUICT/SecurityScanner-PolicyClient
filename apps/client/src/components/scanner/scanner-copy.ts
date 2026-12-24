import type { RepositoryScannerStatus, ScannerProblem, ScannerStepState } from '@/libs/scanner'

export type ScannerTone = 'ok' | 'attention' | 'waiting' | 'none'

const reasons: Record<string, string> = {
  intent_key_missing: 'the TypeSafe key is missing',
  record_upload_missing: 'scan results can’t be read',
  record_unreadable: 'scan results can’t be read',
  job_file_invalid: 'job.yml is invalid',
  scanner_action_unavailable: 'the scanner action can’t be used',
  action_not_pinned: 'the scanner isn’t pinned to a commit',
  shallow_checkout: 'the checkout is shallow',
  app_access_lost: 'GitHub access was lost',
  workflow_missing: 'the workflow is missing',
  workflow_only_on_branch: 'the workflow isn’t on the default branch',
  base_changed: 'the target branch changed during the scan',
  last_run_errored: 'the last scan failed',
  skill_outside_scan_paths: 'some skills aren’t scanned',
}

/** The one line a repository row shows: what the scanner is doing and, if it is broken, why. */
export function rowStatus(status: RepositoryScannerStatus | 'checking' | 'failed'): { label: string; tone: ScannerTone } {
  if (status === 'checking') return { label: 'Checking scanner…', tone: 'none' }
  if (status === 'failed') return { label: 'Couldn’t check scanner', tone: 'none' }
  switch (status.status) {
    case 'active': return { label: 'Scanner active', tone: 'ok' }
    case 'detected_waiting': return { label: 'Scanner set up, waiting for the first scan', tone: 'waiting' }
    case 'not_set_up': return { label: 'No scanner', tone: 'none' }
    case 'needs_attention': {
      const reason = reasons[status.problems[0]?.code ?? '']
      return { label: reason ? `Scanner needs attention: ${reason}` : 'Scanner needs attention', tone: 'attention' }
    }
  }
}

export function pageHeading(status: RepositoryScannerStatus): { title: string; sentence: string } {
  switch (status.status) {
    case 'active': return { title: 'Scanner active', sentence: 'The scanner runs on pull requests that touch your skills and knowledge.' }
    case 'detected_waiting': return { title: 'Waiting for the first scan', sentence: 'The workflow is on the default branch. This turns Active after the next pull request that changes scanned files is scanned.' }
    case 'not_set_up': return { title: 'No scanner on this repository yet', sentence: 'Policy Desk can open a pull request with the two files the scanner needs. You check it and merge it.' }
    case 'needs_attention': return { title: 'Scanner needs attention', sentence: 'Scans can keep running, but some results may be missing until this is fixed.' }
  }
}

export const stepLabels: Record<string, string> = {
  app_access: 'The GitHub App can read this repository',
  repository_linked: 'Linked to this workspace',
  workflow: 'Scanner workflow found',
  job_file: 'job.yml is valid',
  latest_run: 'Last scan seen',
  annotations: 'GitHub check annotations are readable',
  record: 'Scan record readable',
  intent_analysis: 'TypeSafe key for Jev intent analysis',
}

export const stepStateLabels: Record<ScannerStepState, string> = { passed: 'Passed', failed: 'Failed', pending: 'Waiting', skipped: 'Skipped' }

/** What to tell people for a problem, in the product's words rather than the server's. */
export function problemText(problem: ScannerProblem): string {
  if (problem.code === 'intent_key_missing') return 'The last scan says TYPESAFE_API_KEY is missing. Jev needs a TypeSafe key; it’s a paid service. Buy a key at typesafe.ai, then add it to this repository as an Actions secret named TYPESAFE_API_KEY. Policy Desk never sees or stores the key.'
  return problem.fix
}

const linkLabels: Record<string, string> = {
  typesafe: 'Buy a key at typesafe.ai',
  actions_secrets: 'Open Actions secrets',
  setup_pr: 'Open the setup pull request',
}

/** Buttons appear only where there is a real place to go; only GitHub and typesafe.ai links are followed. */
export function problemActions(problem: ScannerProblem): { key: string; label: string; href: string }[] {
  return Object.entries(problem.links ?? {})
    .filter(([key, href]) => linkLabels[key] && /^https:\/\/(github\.com|typesafe\.ai)\//.test(href))
    .map(([key, href]) => ({ key, label: linkLabels[key]!, href }))
}
