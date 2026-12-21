import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildQuickStartCurl,
  describeApiKey,
  filterApiKeys,
  getApiKeyCounts,
  resolveCreatorName,
  sortApiKeys,
} from '../../apps/client/src/libs/api-keys/describe.ts'

const NOW = new Date('2026-12-20T12:00:00.000Z')

function makeKey(overrides: Record<string, unknown> = {}) {
  return {
    id: 'key-1',
    workspaceId: 'ws-1',
    name: 'CI scanner',
    prefix: 'pdk_live_Qk3v',
    scopes: ['policies:read'],
    createdBy: 'user-1',
    createdAt: '2026-10-12T12:00:00.000Z',
    lastUsedAt: '2026-12-20T11:56:00.000Z',
    expiresAt: '2027-01-10T12:00:00.000Z',
    revokedAt: null,
    ...overrides,
  }
}

describe('describeApiKey', () => {
  it('treats a non-revoked, non-expired key as active', () => {
    const info = describeApiKey(makeKey(), NOW)
    assert.equal(info.status, 'active')
    assert.equal(info.isActive, true)
    assert.equal(info.isStale, false)
    assert.equal(info.expiryTone, 'normal')
    assert.equal(info.lastUsedLabel, 'Used 4 min ago')
  })

  it('prefers revoked over expired in history status', () => {
    const info = describeApiKey(
      makeKey({
        revokedAt: '2026-12-01T12:00:00.000Z',
        expiresAt: '2026-11-01T12:00:00.000Z',
      }),
      NOW,
    )
    assert.equal(info.status, 'revoked')
    assert.equal(info.isActive, false)
    assert.equal(info.isStale, false)
  })

  it('marks an unrevoked key past expiresAt as expired', () => {
    const info = describeApiKey(
      makeKey({ expiresAt: '2026-12-19T12:00:00.000Z' }),
      NOW,
    )
    assert.equal(info.status, 'expired')
    assert.equal(info.isActive, false)
    assert.equal(info.isStale, false)
  })

  it('flags keys expiring within 14 days as warn and within 3 days as danger', () => {
    const warn = describeApiKey(makeKey({ expiresAt: '2026-12-25T12:00:00.000Z' }), NOW)
    assert.equal(warn.expiryTone, 'warn')
    assert.equal(warn.daysUntilExpiry, 5)
    assert.match(warn.expiryLabel, /in 5 days/)

    const danger = describeApiKey(makeKey({ expiresAt: '2026-12-21T12:00:00.000Z' }), NOW)
    assert.equal(danger.expiryTone, 'danger')
    assert.equal(danger.daysUntilExpiry, 1)
    assert.match(danger.expiryLabel, /tomorrow/i)
  })

  it('marks keys with no recorded use for 90+ days as stale without auto-revoking', () => {
    const usedBefore = describeApiKey(
      makeKey({
        createdAt: '2026-03-03T12:00:00.000Z',
        lastUsedAt: '2026-09-15T12:00:00.000Z',
      }),
      NOW,
    )
    assert.equal(usedBefore.status, 'active')
    assert.equal(usedBefore.isStale, true)
    assert.equal(usedBefore.staleDays, 96)
    assert.equal(usedBefore.staleMessage, 'Not used in 96 days. If no tool needs it, revoke it.')

    const neverUsed = describeApiKey(
      makeKey({
        createdAt: '2026-09-03T12:00:00.000Z',
        lastUsedAt: null,
      }),
      NOW,
    )
    assert.equal(neverUsed.status, 'active')
    assert.equal(neverUsed.isStale, true)
    assert.equal(neverUsed.staleDays, 108)
    assert.equal(neverUsed.lastUsedLabel, 'No use recorded')
    assert.equal(
      neverUsed.staleMessage,
      'No use recorded in the 108 days since it was created. If no tool needs it, revoke it.',
    )
  })

  it('computes tab counts, filters, and sorts consistently', () => {
    const keys = [
      makeKey({ id: 'soon', name: 'SIEM export', expiresAt: '2026-12-25T12:00:00.000Z' }),
      makeKey({ id: 'stale', name: 'Old Snyk', lastUsedAt: '2026-09-15T12:00:00.000Z', expiresAt: '2027-03-03T12:00:00.000Z' }),
      makeKey({ id: 'revoked', name: 'Old runner', revokedAt: '2026-12-04T12:00:00.000Z', createdAt: '2026-06-06T12:00:00.000Z' }),
      makeKey({ id: 'expired', name: 'Load test', expiresAt: '2026-11-01T12:00:00.000Z', createdAt: '2026-10-02T12:00:00.000Z' }),
    ]

    assert.deepEqual(getApiKeyCounts(keys, NOW), { active: 2, stale: 1, history: 2 })
    assert.deepEqual(
      sortApiKeys(filterApiKeys(keys, 'active', '', NOW), 'expires-soonest').map((k) => k.id),
      ['soon', 'stale'],
    )
    assert.deepEqual(
      sortApiKeys(filterApiKeys(keys, 'stale', '', NOW), 'expires-soonest').map((k) => k.id),
      ['stale'],
    )
    assert.deepEqual(
      sortApiKeys(filterApiKeys(keys, 'history', '', NOW), 'newest').map((k) => k.id),
      ['expired', 'revoked'],
    )
    assert.deepEqual(
      filterApiKeys(keys, 'active', 'pdk_live_qk3v', NOW).map((k) => k.id),
      ['soon', 'stale'],
    )
    assert.deepEqual(
      filterApiKeys(keys, 'history', 'runner', NOW).map((k) => k.id),
      ['revoked'],
    )
  })

  it('falls back to Unavailable when creator is missing or blank', () => {
    const members = new Map([['user-1', 'Nok Siriporn'], ['user-2', '   ']])
    assert.deepEqual(resolveCreatorName('user-1', members), { name: 'Nok Siriporn', unavailable: false })
    assert.deepEqual(resolveCreatorName('user-2', members), { name: 'Unavailable', unavailable: true })
    assert.deepEqual(resolveCreatorName('missing', members), { name: 'Unavailable', unavailable: true })
    assert.deepEqual(resolveCreatorName(null, members), { name: 'Unavailable', unavailable: true })
  })

  it('builds a quick-start curl snippet with $POLICYDESK_ACCESS_TOKEN and no plaintext secret', () => {
    const snippet = buildQuickStartCurl('https://api.example.com/api/v1', 'ws_8f2c')
    assert.match(snippet, /Authorization: Bearer \$POLICYDESK_ACCESS_TOKEN/)
    assert.match(snippet, /https:\/\/api\.example\.com\/api\/v1\/workspaces\/ws_8f2c\/policies\?status=active/)
    assert.doesNotMatch(snippet, /pdk_live_/)
  })
})
