import type { Page } from '@playwright/test'

export const sampleId = 'f1111111-1111-4111-8111-111111111111'
const repositoryId = 'f2222222-2222-4222-8222-222222222222'
const date = '2026-12-18T10:00:00Z'

const sample = {
  id: sampleId, primary_path: 'knowledge/pricing.md', file_count: 1,
  repository_full_name: 'example/catalogue', pr_number: 33, repository_id: repositoryId,
  scanner_verdict: 'needs_review', decision: 'risky', severity: 'medium',
  risk_type_keys: ['misinformation'], reviewer_name: 'Alex Reviewer', decided_at: date,
  disagreement: ['scanner-missed'], complete: true, excluded: false, revision: 2,
}

export async function mockTraining(page: Page, workspaceId: string) {
  let excluded = false
  let days: number | null = null
  let downloaded = false
  let attempt = 0
  let purged = false
  const downloadQueries: URLSearchParams[] = []
  await page.route(/\/api\/v1\/workspaces\/[^/]+\/training-/, async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.split(`/${workspaceId}/`)[1]
    const filtered = url.searchParams.get('decision') === 'risky'
    switch (path) {
      case 'training-samples/summary':
        return route.fulfill({ json: { total: filtered ? 2 : 3, safe: filtered ? 0 : 1, risky: 2, disagreements: 1, incomplete: 0, excluded: Number(excluded), ready_for_fine_tuning: (filtered ? 2 : 3) - Number(excluded), top_risk_types: [{ key: 'misinformation', name: 'Misinformation', samples: 2 }] } })
      case 'training-samples':
        return route.fulfill({ json: url.searchParams.has('cursor')
          ? { items: [{ ...sample, id: 'next', primary_path: 'notes.md' }], next_cursor: null }
          : { items: [{ ...sample, excluded }], next_cursor: 'second' } })
      case `training-samples/${sampleId}`:
        return route.fulfill({ json: {
          ...sample, head_sha: '123456789', scanner: { verdict: 'needs_review', reasons: ['Pricing differs'] },
          links: { pr_url: 'https://github.com/example/catalogue/pull/33', repository_id: repositoryId, scan_run_id: 'scan', review_id: 'review-1' },
          answer: { ...sample, risk_types: [{ key: 'misinformation', name: 'Misinformation' }], reason: 'Old pricing', decided_at: date },
          files: [{ id: 'file-id', path: sample.primary_path, status: purged ? 'purged' : 'captured', text: null, text_omitted: !purged, findings: [] }],
          history: [{ id: 1, kind: 'edited', revision: 2, actor_name: 'Alex Reviewer', created_at: date, details: {} }],
          other_findings: [], excluded,
        } })
      case `training-samples/${sampleId}/files/file-id`:
        return route.fulfill({ json: { id: 'file-id', path: sample.primary_path, text: 'Price ⟦U+200B⟧', invisible_count: 1, findings: [{ path: sample.primary_path, line_start: 1, severity: 'medium', message: 'Check price' }] } })
      case `training-samples/${sampleId}/exclusion`:
        excluded = route.request().postDataJSON().excluded
        return route.fulfill({ json: { id: sampleId, excluded, excluded_at: date, excluded_by: 'admin' } })
      case 'training-data/download': {
        downloadQueries.push(url.searchParams)
        attempt += 1
        if (attempt === 1) return route.fulfill({ status: 413, json: { detail: 'Too many samples' } })
        if (attempt === 2) return route.fulfill({ status: 429, headers: { 'Retry-After': '60', 'Access-Control-Expose-Headers': 'Retry-After' }, json: { detail: 'Too many downloads' } })
        downloaded = true
        return route.fulfill({ contentType: 'application/x-ndjson', body: '{"messages":[]}\n' })
      }
      case 'training-downloads':
        return route.fulfill({ json: { items: downloaded ? [{ id: 'download', actor_name: 'Alex Reviewer', format: 'messages', filters: { decision: 'risky' }, sample_count: 2, status: 'completed', created_at: date }] : [], next_cursor: null } })
      case 'training-settings':
        if (route.request().method() === 'PUT') days = route.request().postDataJSON().retention_days
        return route.fulfill({ json: { retention_days: days } })
      default: return route.abort()
    }
  })
  return Object.assign(downloadQueries, { setPurged: (value: boolean) => { purged = value } })
}
