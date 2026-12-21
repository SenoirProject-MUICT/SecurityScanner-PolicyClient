import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DAY_MS, isSetupGuideVisible, isUpdateCardHidden, nextFinishedSessions, parseSetupGuide, parseUpdateHide,
  serializeSetupGuide, serializeUpdateHide, setupGuideRestorable, snoozeSetupGuide, skipUpdate, remindAboutUpdateTomorrow, FINISHED_SESSIONS_LIMIT,
} from './snooze.ts'

const now = Date.UTC(2026, 11, 21, 9, 0, 0)

test('a setup record from before the cards still reads: open stays open, hidden means off', () => {
  assert.deepEqual(parseSetupGuide('open'), { state: 'open' })
  assert.deepEqual(parseSetupGuide('hidden'), { state: 'off' })
})

test('no record, or one we cannot read, means setup was never started here', () => {
  assert.equal(parseSetupGuide(null), null)
  assert.equal(parseSetupGuide('{nope'), null)
  assert.equal(parseSetupGuide(JSON.stringify({ state: 'weird' })), null)
})

test('a snoozed guide stays away until its time is up, and an off guide never returns on its own', () => {
  const twoDays = snoozeSetupGuide(2, now)
  assert.equal(twoDays.state, 'snoozed')
  assert.equal(twoDays.until, now + 2 * DAY_MS)
  assert.equal(isSetupGuideVisible(twoDays, now + 2 * DAY_MS - 1), false)
  assert.equal(isSetupGuideVisible(twoDays, now + 2 * DAY_MS), true)
  assert.equal(isSetupGuideVisible({ state: 'off' }, now + 400 * DAY_MS), false)
  assert.equal(isSetupGuideVisible({ state: 'open' }, now), true)
  assert.equal(isSetupGuideVisible(null, now), false)
})

test('the setup record survives a round trip through storage', () => {
  const week = snoozeSetupGuide(7, now)
  assert.deepEqual(parseSetupGuide(serializeSetupGuide(week)), week)
  assert.deepEqual(parseSetupGuide(serializeSetupGuide({ state: 'off' })), { state: 'off' })
})

test('the profile menu offers the guide back only while it is hidden', () => {
  assert.equal(setupGuideRestorable({ state: 'off' }, now), true)
  assert.equal(setupGuideRestorable(snoozeSetupGuide(2, now), now), true)
  assert.equal(setupGuideRestorable(snoozeSetupGuide(2, now), now + 3 * DAY_MS), false)
  assert.equal(setupGuideRestorable({ state: 'open' }, now), false)
  assert.equal(setupGuideRestorable(null, now), false)
})

test('remind me tomorrow hides one version for a day', () => {
  const hide = remindAboutUpdateTomorrow('1.4.0', now)
  assert.equal(isUpdateCardHidden(hide, '1.4.0', now + DAY_MS - 1), true)
  assert.equal(isUpdateCardHidden(hide, '1.4.0', now + DAY_MS), false)
})

test('skip hides that version until a newer one is out', () => {
  const hide = skipUpdate('1.4.0')
  assert.equal(isUpdateCardHidden(hide, '1.4.0', now + 900 * DAY_MS), true)
  assert.equal(isUpdateCardHidden(hide, '1.5.0', now), false)
  assert.equal(isUpdateCardHidden(null, '1.4.0', now), false)
})

test('the update record survives storage and ignores junk', () => {
  const hide = remindAboutUpdateTomorrow('1.4.0', now)
  assert.deepEqual(parseUpdateHide(serializeUpdateHide(hide)), hide)
  assert.deepEqual(parseUpdateHide(serializeUpdateHide(skipUpdate('1.4.0'))), skipUpdate('1.4.0'))
  assert.equal(parseUpdateHide('nope'), null)
  assert.equal(parseUpdateHide(JSON.stringify({ until: 3 })), null)
})

test('a finished guide is counted once per session and goes after the third', () => {
  assert.deepEqual(nextFinishedSessions(0, false), { count: 1, gone: false })
  assert.deepEqual(nextFinishedSessions(1, true), { count: 1, gone: false })
  assert.deepEqual(nextFinishedSessions(FINISHED_SESSIONS_LIMIT - 1, false), { count: FINISHED_SESSIONS_LIMIT, gone: false })
  assert.deepEqual(nextFinishedSessions(FINISHED_SESSIONS_LIMIT, false), { count: FINISHED_SESSIONS_LIMIT + 1, gone: true })
})
