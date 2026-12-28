import { expect, test } from '@playwright/test'
import {
  addDaysToKey,
  buildEndingMonthTicks,
  buildEndingPolicies,
  buildNeedRows,
  buildPolicyBarParts,
  describeImportantChange,
  formatAgeDays,
  policyChangeVerb,
  type PolicySummary,
} from '../../../apps/client/src/pages/overview/overview-model'
import type { OverviewNeeds } from '../../../apps/client/src/libs/overview/types'

const TODAY = '2026-12-28'

function policy(values: Partial<PolicySummary> & Pick<PolicySummary, 'id' | 'lifecycle'>): PolicySummary {
  return {
    name: values.id,
    effectiveFrom: null,
    effectiveUntil: null,
    ownerId: 'user-1',
    createdBy: 'Alex Morgan',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...values,
  }
}

test.describe('overview model', () => {
  test('orders need rows and omits zero or server-hidden rows', () => {
    const needs: OverviewNeeds = {
      reviews: {
        count: 3,
        oldest_started_at: '2026-12-25T10:00:00Z',
        oldest_days: 3,
        sample: {
          review_id: 'rev-1',
          repository_id: 'repo-1',
          repository_name: 'support-skills',
          pr_number: 214,
          pr_title: 'Update reply guide',
          suggested_severity: 'high',
          started_at: '2026-12-25T10:00:00Z',
        },
      },
      scanner: {
        count: 1,
        items: [{ repository_id: 'repo-2', repository_name: 'kb-articles', problem_code: 'intent_key_missing' }],
      },
      blocked: {
        count: 0,
        items: [],
      },
      failed: {
        count: 1,
        items: [{ merge_request_id: 'mr-88', scan_run_id: 'run-88', repository_id: 'repo-3', repository_name: 'refunds-agent', pr_number: 88, pr_title: 'Fix greeting' }],
      },
      approve: null,
      ending: {
        count: 2,
        items: [
          { id: 'pol-1', name: 'Holiday returns', effective_until: '2026-12-31' },
          { id: 'pol-2', name: 'Year-end freeze', effective_until: '2027-01-02' },
        ],
      },
      drafts: null,
      invites: null,
    }

    const rows = buildNeedRows(needs, { workspaceId: 'ws-1', role: 'security_admin' })
    expect(rows.map((row) => row.key)).toEqual(['reviews', 'scanner', 'failed', 'ending'])
    // Scan error opens the pull request (no "Scan again" button yet).
    const failed = rows.find((row) => row.key === 'failed')!
    expect(failed.actionLabel).toBe('Open')
    expect(failed.href).toBe('/ws-1/repositories/repo-3/mr-88')
    // TypeSafe key missing flag is surfaced for the TypeSafe logo.
    const scanner = rows.find((row) => row.key === 'scanner')!
    expect(scanner.hasTypeSafeKeyMissing).toBe(true)
    expect(scanner.actionLabel).toBe('Fix')
  })

  test('reviewer scanner row uses Open and never hints at hidden rows', () => {
    const needs: OverviewNeeds = {
      reviews: null,
      scanner: { count: 1, items: [{ repository_id: 'repo-2', repository_name: 'kb-articles', problem_code: 'intent_key_missing' }] },
      blocked: { count: 1, items: [{ merge_request_id: 'mr-1', scan_run_id: 'run-1', repository_id: 'repo-1', repository_name: 'support-skills', pr_number: 209, pr_title: 'Fix' }] },
      failed: { count: 0, items: [] },
      approve: null,
      ending: { count: 0, items: [] },
      drafts: null,
      invites: null,
    }

    const rows = buildNeedRows(needs, { workspaceId: 'ws-1', role: 'reviewer' })
    expect(rows.map((row) => row.key)).toEqual(['scanner', 'blocked'])
    expect(rows[0].actionLabel).toBe('Open')
    expect(rows[0].href).toBe('/ws-1/repositories/repo-2')
  })

  test('builds policy bar parts with the agreed state words and respects review off', () => {
    const policies = [
      policy({ id: 'a1', lifecycle: 'active' }),
      policy({ id: 'a2', lifecycle: 'active' }),
      policy({ id: 's1', lifecycle: 'scheduled' }),
      policy({ id: 'p1', lifecycle: 'pending' }),
      policy({ id: 'd1', lifecycle: 'draft' }),
      policy({ id: 'r1', lifecycle: 'rejected' }),
      policy({ id: 'i1', lifecycle: 'inactive' }),
    ]

    const on = buildPolicyBarParts(policies, true)
    expect(on.map((part) => [part.label, part.value])).toEqual([
      ['Active', 2],
      ['Starts later', 1],
      ['Waiting for approval', 1],
      ['Draft', 1],
      ['Sent back', 1],
      ['Off', 1],
    ])

    const off = buildPolicyBarParts(policies, false)
    expect(off.map((part) => [part.label, part.value])).toEqual([
      ['Active', 2],
      ['Starts later', 1],
      ['Draft', 1],
      ['Off', 1],
    ])
  })

  test('lists policies ending in the next 90 days, earliest first, skipping inactive and rejected', () => {
    const policies = [
      policy({ id: 'late', name: 'Supplier rules', lifecycle: 'active', effectiveUntil: addDaysToKey(TODAY, 89) }),
      policy({ id: 'soon', name: 'Holiday returns', lifecycle: 'active', effectiveUntil: addDaysToKey(TODAY, 3) }),
      policy({ id: 'inactive', name: 'Old rule', lifecycle: 'inactive', effectiveUntil: addDaysToKey(TODAY, 2) }),
      policy({ id: 'rejected', name: 'Sent back rule', lifecycle: 'rejected', effectiveUntil: addDaysToKey(TODAY, 4) }),
      policy({ id: 'too-far', name: 'Far rule', lifecycle: 'active', effectiveUntil: addDaysToKey(TODAY, 91) }),
      policy({ id: 'past', name: 'Past rule', lifecycle: 'active', effectiveUntil: addDaysToKey(TODAY, -1) }),
    ]

    const ending = buildEndingPolicies(policies, TODAY, 90)
    expect(ending.map((item) => [item.name, item.daysLeft, item.soon])).toEqual([
      ['Holiday returns', 3, true],
      ['Supplier rules', 89, false],
    ])
  })

  test('formats age days cleanly', () => {
    expect(formatAgeDays(0)).toBe('today')
    expect(formatAgeDays(1)).toBe('1 day')
    expect(formatAgeDays(5)).toBe('5 days')
    expect(formatAgeDays(null)).toBe('')
  })

  test('formats Important changes as short sentences without guessing missing details', () => {
    const text = (parts: ReturnType<typeof describeImportantChange>) => parts.map((part) => part.text).join('')
    expect(text(describeImportantChange({ action: 'scanner.trust_changed', target_label: 'kb-articles', details: { after: { enabled: false } } }))).toBe('Trust checks off for kb-articles')
    expect(text(describeImportantChange({ action: 'scanner.trust_changed', target_label: 'hr-assistant', details: { enabled: true } }))).toBe('Trust checks on for hr-assistant')
    expect(text(describeImportantChange({ action: 'scanner.trust_changed', target_label: 'hr-assistant', details: {} }))).toBe('Trust checks changed for hr-assistant')
    expect(text(describeImportantChange({ action: 'member.role_changed', target_label: 'Mint Srisai', details: { after: { role: 'security_admin' } } }))).toBe('Mint Srisai is now a security admin')
    expect(text(describeImportantChange({ action: 'member.role_changed', target_label: 'Mint Srisai', details: {} }))).toBe('Mint Srisai role changed')
    expect(text(describeImportantChange({ action: 'api_key.created', target_label: 'Release pipeline', details: {} }))).toBe('API key Release pipeline created')
    expect(text(describeImportantChange({ action: 'api_key.revoked', target_label: 'Old pipeline', details: {} }))).toBe('API key Old pipeline deleted')
    expect(text(describeImportantChange({ action: 'github.repository_linked', target_label: 'refunds-agent', details: {} }))).toBe('refunds-agent linked')
    expect(text(describeImportantChange({ action: 'github.repository_unlinked', target_label: 'old-repo', details: {} }))).toBe('old-repo unlinked')
    expect(text(describeImportantChange({ action: 'repository.history_deleted', target_label: 'kb-articles', details: {} }))).toBe('Scan history deleted for kb-articles')
    expect(text(describeImportantChange({ action: 'workspace.review_setting_changed', target_label: '', details: { after: { enabled: true } } }))).toBe('Policy approval turned on')
    expect(text(describeImportantChange({ action: 'workspace.self_approval_changed', target_label: '', details: { after: { enabled: false } } }))).toBe('Own-PR decisions stopped')
  })

  test('computes Ending in 90 days month tick positions from today', () => {
    const dec28 = buildEndingMonthTicks('2026-12-28', 90)
    expect(dec28.map((tick) => tick.label)).toEqual(['Feb', 'Mar'])
    expect(dec28[0].percent).toBeCloseTo((35 / 90) * 100, 1)
    expect(dec28[1].percent).toBeCloseTo((63 / 90) * 100, 1)

    const dec10 = buildEndingMonthTicks('2026-12-10', 90)
    expect(dec10.map((tick) => tick.label)).toEqual(['Jan', 'Feb', 'Mar'])
    expect(dec10[0].percent).toBeCloseTo((22 / 90) * 100, 1)
    expect(dec10[1].percent).toBeCloseTo((53 / 90) * 100, 1)
    expect(dec10[2].percent).toBeCloseTo((81 / 90) * 100, 1)

    const jun01 = buildEndingMonthTicks('2026-06-01', 90)
    expect(jun01.map((tick) => tick.label)).toEqual(['Jul', 'Aug'])
    expect(jun01[0].percent).toBeCloseTo((30 / 90) * 100, 1)
    expect(jun01[1].percent).toBeCloseTo((61 / 90) * 100, 1)
  })

  test('maps every real backend policy_approval_events action to plain wording', () => {
    expect(policyChangeVerb('submitted')).toBe('sent for approval')
    expect(policyChangeVerb('approved')).toBe('approved')
    expect(policyChangeVerb('rejected')).toBe('sent back')
    expect(policyChangeVerb('reopened')).toBe('edited')
    expect(policyChangeVerb('deactivated')).toBe('turned off')
    expect(policyChangeVerb('reactivated')).toBe('turned on')
    expect(policyChangeVerb('published')).toBe('published')
    expect(policyChangeVerb('returned_to_draft')).toBe('moved back to draft')
    expect(policyChangeVerb('labels_changed')).toBe('labels changed')
  })
})
