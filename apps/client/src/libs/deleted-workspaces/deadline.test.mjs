import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatRestoreDate, formatRestoreDeadline, remainingUntil, remainingTextKey, shortWorkspaceId } from './deadline.ts'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

describe('remainingUntil', () => {
  const now = Date.parse('2026-12-30T07:00:00Z')

  it('counts whole days up to the 30-day window', () => {
    assert.deepEqual(remainingUntil(new Date(now + 30 * DAY).toISOString(), now), { expired: false, unit: 'days', count: 30 })
    assert.deepEqual(remainingUntil(new Date(now + 2 * DAY).toISOString(), now), { expired: false, unit: 'days', count: 2 })
  })

  it('rounds up a partial day so the deadline is never understated', () => {
    assert.deepEqual(remainingUntil(new Date(now + 2 * DAY + 1).toISOString(), now), { expired: false, unit: 'days', count: 3 })
    assert.deepEqual(remainingUntil(new Date(now + 30 * DAY + HOUR).toISOString(), now), { expired: false, unit: 'days', count: 30 })
  })

  it('switches to hours and then minutes close to the deadline', () => {
    assert.deepEqual(remainingUntil(new Date(now + 4 * HOUR).toISOString(), now), { expired: false, unit: 'hours', count: 4 })
    assert.deepEqual(remainingUntil(new Date(now + HOUR - 1).toISOString(), now), { expired: false, unit: 'minutes', count: 60 })
    assert.deepEqual(remainingUntil(new Date(now + 12 * MINUTE).toISOString(), now), { expired: false, unit: 'minutes', count: 12 })
    assert.deepEqual(remainingUntil(new Date(now + 500).toISOString(), now), { expired: false, unit: 'minutes', count: 1 })
  })

  it('is expired at the inclusive deadline, after it, or with an unreadable date', () => {
    assert.deepEqual(remainingUntil(new Date(now).toISOString(), now), { expired: true })
    assert.deepEqual(remainingUntil(new Date(now - 1).toISOString(), now), { expired: true })
    assert.deepEqual(remainingUntil('not a date', now), { expired: true })
  })
})

describe('remainingTextKey', () => {
  it('maps the unit and count to the i18n keys, including singular and plural', () => {
    assert.equal(remainingTextKey({ expired: false, unit: 'days', count: 30 }), 'deletedWorkspaces.remaining.daysMany')
    assert.equal(remainingTextKey({ expired: false, unit: 'days', count: 1 }), 'deletedWorkspaces.remaining.daysOne')
    assert.equal(remainingTextKey({ expired: false, unit: 'hours', count: 4 }), 'deletedWorkspaces.remaining.hoursMany')
    assert.equal(remainingTextKey({ expired: false, unit: 'hours', count: 1 }), 'deletedWorkspaces.remaining.hoursOne')
    assert.equal(remainingTextKey({ expired: false, unit: 'minutes', count: 12 }), 'deletedWorkspaces.remaining.minutesMany')
    assert.equal(remainingTextKey({ expired: false, unit: 'minutes', count: 1 }), 'deletedWorkspaces.remaining.minutesOne')
    assert.equal(remainingTextKey({ expired: true }), 'deletedWorkspaces.remaining.expired')
  })
})

describe('Bangkok deadline formatting', () => {
  it('shows the restore deadline in Bangkok time with ICT, in English and Thai', () => {
    assert.equal(formatRestoreDeadline('2027-01-29T07:00:00Z', 'en'), '29 Jan 2027, 14:00 ICT')
    assert.equal(formatRestoreDeadline('2027-01-29T07:00:00Z', 'th'), '29 ม.ค. 2570 14:00 ICT')
    assert.equal(formatRestoreDate('2026-12-30T07:00:00Z', 'en'), '30 Dec 2026')
    assert.equal(formatRestoreDate('2026-12-30T07:00:00Z', 'th'), '30 ธ.ค. 2569')
  })

  it('returns an empty string for an unreadable date', () => {
    assert.equal(formatRestoreDeadline('nope', 'en'), '')
    assert.equal(formatRestoreDate('nope', 'en'), '')
  })
})

describe('shortWorkspaceId', () => {
  it('uses the last four readable characters of the id for disambiguating duplicate names', () => {
    assert.equal(shortWorkspaceId('3f9a1c2e-8b7d-4e6f-9a0b-1c2d3e4f5a6b'), '5A6B')
    assert.equal(shortWorkspaceId('mock-workspace-A81'), 'A81')
    assert.equal(shortWorkspaceId(''), '')
  })
})
