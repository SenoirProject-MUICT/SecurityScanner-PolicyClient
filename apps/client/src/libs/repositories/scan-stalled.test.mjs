import assert from 'node:assert/strict'
import test from 'node:test'
import { SCAN_STALLED_AFTER_MS, scanCanBeRunAgain, scanIsStalled } from './scan-stalled.ts'

const now = Date.parse('2026-12-29T10:00:00Z')
const ago = (ms) => new Date(now - ms).toISOString()
const scan = (overrides = {}) => ({ status: 'scanning', started_at: null, created_at: ago(0), ...overrides })

test('SCAN_STALLED_AFTER_MS is 30 minutes', () => {
  assert.equal(SCAN_STALLED_AFTER_MS, 30 * 60 * 1000)
})

test('a scanning run 29m59s old is still scanning', () => {
  const fresh = scan({ created_at: ago(29 * 60_000 + 59_000) })
  assert.equal(scanIsStalled(fresh, now), false)
  assert.equal(scanCanBeRunAgain(fresh, now), false)
})

test('a scanning run 30m01s old has stalled and allows Scan again', () => {
  const old = scan({ created_at: ago(30 * 60_000 + 1_000) })
  assert.equal(scanIsStalled(old, now), true)
  assert.equal(scanCanBeRunAgain(old, now), true)
})

test('the 30-minute threshold is exclusive: exactly 30 minutes is not over it yet', () => {
  const edge = scan({ created_at: ago(30 * 60_000) })
  assert.equal(scanIsStalled(edge, now), false)
})

test('started_at wins over created_at', () => {
  const startedRecently = scan({ created_at: ago(2 * 60 * 60_000), started_at: ago(10 * 60_000) })
  assert.equal(scanIsStalled(startedRecently, now), false)
  const startedLongAgo = scan({ created_at: ago(5 * 60_000), started_at: ago(31 * 60_000) })
  assert.equal(scanIsStalled(startedLongAgo, now), true)
})

test('completed runs are never stalled and can always be run again', () => {
  const completed = scan({ status: 'completed', created_at: ago(31 * 60_000) })
  assert.equal(scanIsStalled(completed, now), false)
  assert.equal(scanCanBeRunAgain(completed, now), true)
})

test('a run with no usable time is not treated as stalled', () => {
  const unknown = scan({ status: 'scanning', started_at: null, created_at: 'not-a-date' })
  assert.equal(scanIsStalled(unknown, now), false)
  assert.equal(scanIsStalled(undefined, now), false)
  assert.equal(scanCanBeRunAgain(undefined, now), false)
})
