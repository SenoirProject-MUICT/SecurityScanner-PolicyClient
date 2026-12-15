import { expect, test } from '@playwright/test'
import { addDaysToKey, buildComingUp, type PolicySummary } from '../../../apps/client/src/pages/overview/overview-model'

const TODAY = '2026-12-14'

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

test.describe('overview coming up model', () => {
  test('lists starts and ends in the next 30 days, earliest first, with lifecycle notes', () => {
    const policies = [
      policy({ id: 'ends-late', lifecycle: 'active', effectiveUntil: addDaysToKey(TODAY, 20) }),
      policy({ id: 'draft-start', lifecycle: 'draft', effectiveFrom: addDaysToKey(TODAY, 3) }),
      policy({ id: 'pending-start', lifecycle: 'pending', effectiveFrom: addDaysToKey(TODAY, 5) }),
      policy({ id: 'scheduled-start', lifecycle: 'scheduled', effectiveFrom: TODAY }),
      policy({ id: 'past', lifecycle: 'active', effectiveFrom: addDaysToKey(TODAY, -1), effectiveUntil: addDaysToKey(TODAY, 31) }),
    ]
    const events = buildComingUp(policies, TODAY, 30)
    expect(events.map((event) => [event.policyId, event.dateKey, event.detail])).toEqual([
      ['scheduled-start', '2026-12-14', 'Starts'],
      ['draft-start', '2026-12-17', 'Starts · still a draft'],
      ['pending-start', '2026-12-19', 'Starts · waiting for approval'],
      ['ends-late', '2027-01-03', 'Ends'],
    ])
    expect(events[0].dateLabel).toBe('Dec 14')
  })

  test('skips inactive and rejected policies because their dates will not take effect', () => {
    const policies = [
      policy({ id: 'inactive', lifecycle: 'inactive', effectiveFrom: addDaysToKey(TODAY, 2), effectiveUntil: addDaysToKey(TODAY, 4) }),
      policy({ id: 'rejected', lifecycle: 'rejected', effectiveFrom: addDaysToKey(TODAY, 3), effectiveUntil: addDaysToKey(TODAY, 5) }),
      policy({ id: 'active-end', lifecycle: 'active', effectiveUntil: addDaysToKey(TODAY, 6) }),
    ]
    const events = buildComingUp(policies, TODAY, 30)
    expect(events.map((event) => event.policyId)).toEqual(['active-end'])
    // The Needs attention count uses the same builder over a 7-day window, counting policies once.
    const soon = buildComingUp(policies, TODAY, 7)
    expect(new Set(soon.map((event) => event.policyId)).size).toBe(1)
  })

  test('a policy that both starts and ends inside the window counts once in the attention number', () => {
    const policies = [policy({ id: 'short', lifecycle: 'active', effectiveFrom: addDaysToKey(TODAY, 2), effectiveUntil: addDaysToKey(TODAY, 4) })]
    const events = buildComingUp(policies, TODAY, 7)
    expect(events).toHaveLength(2)
    expect(new Set(events.map((event) => event.policyId)).size).toBe(1)
  })
})
