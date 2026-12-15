import { expect, test } from '@playwright/test'
import { getPolicyStatusView, formatAppliesWhen } from '../../../apps/client/src/libs/policies/status-view'
import type { Policy, PolicyApprovalEvent } from '../../../apps/client/src/libs/policies/types'

const NOW = new Date(2026, 11, 15, 12, 0, 0)
const base: Policy = { id: 'p', workspaceId: 'w', name: 'Access', description: '', labels: [], status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: 'a', createdBy: 'Alex', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', version: 3, submittedBy: 'other', submittedAt: '2026-12-10T00:00:00Z' }
const event = (action: PolicyApprovalEvent['action'], extra: Partial<PolicyApprovalEvent> = {}): PolicyApprovalEvent => ({ id: action, workspaceId: 'w', policyId: 'p', policyName: 'Access', policyVersion: 3, action, actorId: 'sam', actorName: 'Sam', note: '', selfApproved: false, occurredAt: '2026-12-11T09:00:00Z', ...extra })
const admin = { canReview: true, canEdit: true, currentUserId: 'me', activeWriterCount: 2 }
const reviewer = { canReview: false, canEdit: false, currentUserId: 'me', activeWriterCount: 2 }
const view = (policy: Partial<Policy>, events: PolicyApprovalEvent[], access = admin, review: boolean | undefined = true) => getPolicyStatusView({ ...base, ...policy }, events, access, review, 'ready', NOW)

test.describe('getPolicyStatusView', () => {
  test('active', () => {
    const result = view({}, [event('approved')])
    expect(result).toMatchObject({ state: 'active', title: 'Applies to AI checks', control: { kind: 'switch', checked: true } })
    expect(result.description).toBe('Sam approved version 3 on Dec 11, 2026. It applies until someone turns it off.')
    expect(view({ effectiveUntil: '2027-01-31' }, [event('approved')]).description).toContain('It applies until Jan 31, 2027.')
  })
  test('active, published while review was off', () => {
    expect(view({}, [event('published')], admin, false).description).toBe('Sam published version 3 on Dec 11, 2026, while policy review was off.')
  })
  test('scheduled, ended and turned off', () => {
    expect(view({ effectiveFrom: '2026-12-20', effectiveUntil: '2026-12-31' }, [])).toMatchObject({ state: 'scheduled', title: 'Scheduled to start on Dec 20, 2026', description: 'It applies from Dec 20, 2026 to Dec 31, 2026. Turn it off to stop it starting.' })
    expect(view({ effectiveUntil: '2026-12-01' }, [])).toMatchObject({ state: 'ended', title: 'Ended on Dec 1, 2026', control: { kind: 'edit-dates' } })
    expect(view({ status: 'inactive' }, [event('deactivated')])).toMatchObject({ state: 'turned-off', title: 'Turned off', description: 'Sam turned it off on Dec 11, 2026. It doesn’t apply to AI checks.', control: { kind: 'switch', checked: false } })
  })
  test('draft depends on whether review is on', () => {
    expect(view({ status: 'draft' }, [])).toMatchObject({ title: 'Draft: not submitted', control: { kind: 'submit', label: 'Submit for approval' } })
    expect(view({ status: 'draft' }, [], admin, false)).toMatchObject({ title: 'Draft: not published', control: { kind: 'publish' } })
  })
  test('pending: someone else, own with another admin, own as the only admin', () => {
    const submitted = event('submitted', { note: 'Please check the dates.' })
    expect(view({ status: 'pending' }, [submitted])).toMatchObject({ state: 'pending', title: 'Waiting for your approval', control: { kind: 'decide', canApprove: true }, note: { text: 'Please check the dates.' } })
    expect(view({ status: 'pending', submittedBy: 'me' }, [submitted])).toMatchObject({ state: 'pending-own', title: 'Waiting for another admin', control: { kind: 'decide', canApprove: false }, needsAnotherAdmin: true })
    expect(view({ status: 'pending', submittedBy: 'me' }, [submitted], { ...admin, activeWriterCount: 1 })).toMatchObject({ state: 'pending-only-admin', control: { kind: 'decide', canApprove: true } })
  })
  test('rejected', () => {
    expect(view({ status: 'rejected' }, [event('rejected', { note: 'Needs an owner.' })])).toMatchObject({ state: 'rejected', title: 'Changes requested', description: 'Sam rejected version 3 on Dec 11, 2026.', note: { author: 'Sam', text: 'Needs an owner.' }, control: { kind: 'submit', label: 'Resubmit…' } })
  })
  test('a reviewer never gets a control', () => {
    for (const status of ['active', 'inactive', 'draft', 'pending', 'rejected'] as const) expect(view({ status }, [event('submitted')], reviewer).control, status).toEqual({ kind: 'none' })
    expect(view({}, [event('approved')], reviewer).description).toContain('Only a security admin or the owner can turn a policy on or off.')
  })
  test('review setting loading and failed', () => {
    expect(getPolicyStatusView(base, [], admin, undefined, 'loading', NOW).control).toEqual({ kind: 'loading' })
    expect(getPolicyStatusView(base, [], admin, undefined, 'error', NOW)).toMatchObject({ title: 'Approval status is unavailable', control: { kind: 'retry' } })
  })
  test('when it applies', () => {
    expect(formatAppliesWhen(base)).toBe('From publishing, no end date')
    expect(formatAppliesWhen({ effectiveFrom: '2026-12-17', effectiveUntil: null })).toBe('From Dec 17, 2026')
    expect(formatAppliesWhen({ effectiveFrom: null, effectiveUntil: '2026-12-21' })).toBe('Until Dec 21, 2026')
    expect(formatAppliesWhen({ effectiveFrom: '2026-12-12', effectiveUntil: '2026-12-21' })).toBe('Dec 12, 2026 – Dec 21, 2026')
  })
})
