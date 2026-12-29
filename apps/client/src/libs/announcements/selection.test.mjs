import assert from 'node:assert/strict'
import test from 'node:test'
import { announcementLink, mergeAnnouncementLists, selectAnnouncements } from './selection.ts'

const item = (id, fields = {}) => ({
  id, scope: 'workspace', level: 'important', state: 'active',
  startsAt: '2026-12-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z',
  needsAcknowledgement: true, ...fields,
})
const now = Date.parse('2026-12-29T00:00:00Z')

test('keeps the platform line after reading and queues the workspace window', () => {
  const workspace = item('workspace')
  const platform = item('platform', { scope: 'platform', needsAcknowledgement: false })
  const normal = item('note', { level: 'normal' })
  assert.deepEqual(selectAnnouncements([workspace, platform, normal], now), {
    line: platform, note: normal, next: workspace,
  })
})

test('skips future, expired, ended and dismissed notes', () => {
  const result = selectAnnouncements([
    item('future', { state: 'scheduled' }),
    item('expired', { endsAt: '2026-12-28T00:00:00Z' }),
    item('ended', { state: 'ended' }),
    item('seen', { level: 'normal', needsAcknowledgement: false }),
  ], now)
  assert.deepEqual(result, { line: undefined, note: undefined, next: undefined })
})

test('merges live and scheduled items with the bounded ended history once', () => {
  const live = item('live')
  const ended = item('ended', { state: 'ended' })
  assert.deepEqual(
    mergeAnnouncementLists({ items: [live], canManage: true }, { items: [ended, live], canManage: true }),
    { items: [live, ended], canManage: true },
  )
})

test('only accepts complete HTTPS links without credentials or control characters', () => {
  assert.equal(announcementLink('https://EXAMPLE.test/path')?.hostname, 'example.test')
  for (const link of ['javascript:void(0)', 'http://example.test', 'https://', 'https://name@example.test', 'https://example.test/line\nfeed', 'https://example.test/\u0000']) {
    assert.equal(announcementLink(link), null)
  }
})
