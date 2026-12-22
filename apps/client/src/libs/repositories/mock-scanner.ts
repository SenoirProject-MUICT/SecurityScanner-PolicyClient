import type { components } from '@/libs/api/scanner.generated'
import type { ReviewRequest } from './types'

export function mockScans(request: ReviewRequest): components['schemas']['ScanRun'][] {
  if (request.number !== 131) return []
  const trusted: components['schemas']['ScanRun'] = {
    id: 'mock-trusted-scan', repository_id: request.repositoryId, merge_request_id: request.id,
    provider_run_id: 48, run_attempt: 1, pr_number: request.number, head_sha: request.headSha,
    base_sha: request.baseSha, workflow_path: '.github/workflows/skillscan.yml', check_run_id: 148,
    status: 'completed', authority: 'trusted', advisory_reason: null, verdict: 'review',
    reasons: ['The policy library copy needs review.'], severity_counts: { medium: 1, low: 1 },
    category_counts: { 'Policy wording': 2 }, finding_count_total: 2, findings_truncated: false,
    scanner_version: '1.4.0', rulepack_version: null, policy_source: 'built-in default',
    policy_version: null, policy_hash: null, content_hash: null, created_at: request.updatedAt,
    started_at: request.updatedAt, completed_at: request.updatedAt, superseded_at: null, is_current_trusted: true,
  }
  return [{ ...trusted, id: 'mock-advisory-scan', provider_run_id: 49, check_run_id: 149,
    authority: 'advisory', advisory_reason: 'fork', verdict: 'allow', is_current_trusted: false,
    reasons: [], severity_counts: {}, category_counts: {}, finding_count_total: 0,
  }, trusted]
}

export const mockFindings: components['schemas']['ScanFinding'][] = [
  { path: 'src/components/policies-section.tsx', line_start: 120, line_end: 120, rule_id: 'PW-001',
    severity: 'medium', level: null, message: 'The heading can be clearer.', evidence: '<h2>Start your policy library</h2>', truncated: false },
  { path: 'src/assets/library-empty.png', line_start: 1, line_end: 1, rule_id: 'PW-002',
    severity: 'low', level: null, message: 'Check the illustration’s alternative text.', evidence: null, truncated: false },
]

export function mockChecks(request: ReviewRequest): components['schemas']['PullRequestChecks'] {
  const empty = { head_sha: request.headSha, runs: [], too_many_runs: false }
  if (request.number !== 131) return empty
  const repo = `https://github.com/${request.repositoryFullName}`
  const success = { status: 'completed', conclusion: 'success', duration_seconds: 72 }
  const running = { status: 'in_progress', duration_seconds: 42 }
  return { ...empty, runs: [
    { ...running, name: 'CI', id: 50, run_attempt: 1, html_url: `${repo}/actions/runs/50`, too_many_jobs: false, jobs: [
      { ...success, name: 'Build', id: 501, html_url: `${repo}/actions/runs/50/job/501`, is_scanner: false, steps: [] },
      { ...running, name: 'Unit tests', id: 502, html_url: `${repo}/actions/runs/50/job/502`, is_scanner: false, steps: [
        { ...success, name: 'Check out code', number: 1, duration_seconds: 2 },
        { ...running, name: 'Run tests', number: 2 },
        { name: 'Upload results', status: 'queued', number: 3 },
      ] },
    ] },
    { ...success, name: 'Security scanner', id: 48, run_attempt: 1, html_url: `${repo}/actions/runs/48`, too_many_jobs: false, jobs: [
      { ...success, name: 'Scan', id: 481, html_url: `${repo}/actions/runs/48/job/481`, is_scanner: true, steps: [] },
    ] },
  ] }
}
