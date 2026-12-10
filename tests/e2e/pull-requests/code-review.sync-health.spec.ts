import { OUT_OF_DATE_AFTER_MS, connectionProblem, isOutOfDate } from '../../../apps/client/src/libs/repositories/sync-health'
import { expect, test } from '../support/fixtures'

test.describe('Code review sync health', () => {
  test.skip(({ mode }) => mode !== 'mock', 'pure logic, one run is enough')

  const now = Date.parse('2026-12-10T12:00:00Z')
  const ago = (milliseconds: number) => new Date(now - milliseconds).toISOString()

  test('a sync is out of date only once it is older than the limit @smoke', () => {
    expect(isOutOfDate(ago(OUT_OF_DATE_AFTER_MS - 1), now)).toBe(false)
    expect(isOutOfDate(ago(OUT_OF_DATE_AFTER_MS), now)).toBe(false)
    expect(isOutOfDate(ago(OUT_OF_DATE_AFTER_MS + 1), now)).toBe(true)
    expect(isOutOfDate(null, now), 'never synced is unknown, not out of date').toBe(false)
  })

  test('a suspension or a failed sync outranks being out of date @regression', () => {
    const old = ago(OUT_OF_DATE_AFTER_MS * 2)
    expect(connectionProblem({ status: 'suspended', syncError: 'x', lastSyncedAt: old }, now)).toBe('suspended')
    expect(connectionProblem({ status: 'active', syncError: 'x', lastSyncedAt: old }, now)).toBe('failed')
    expect(connectionProblem({ status: 'active', syncError: null, lastSyncedAt: old }, now)).toBe('stale')
    expect(connectionProblem({ status: 'active', syncError: null, lastSyncedAt: ago(0) }, now)).toBeNull()
  })
})
