import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { demoNotifications } from './demo.ts'

const catalogue = readFileSync(
  fileURLToPath(new URL('../../../../backend/src/policydesk_api/services/notification_catalogue.py', import.meta.url)),
  'utf8',
)
const realTypes = new Set([...catalogue.matchAll(/^\s{4}"([a-z_]+\.[a-z_]+)": NotificationType\(/gm)].map((match) => match[1]))

test('the mock demo notifications use the real server type names', () => {
  assert.ok(realTypes.size >= 20)
  const items = demoNotifications(new Date('2026-12-28T10:00:00Z').getTime())
  assert.ok(items.length >= 10)
  for (const item of items) assert.ok(realTypes.has(item.type), `unknown notification type ${item.type}`)
})

test('the mock demo data shows every new kind added with the catalogue', () => {
  const types = new Set(demoNotifications(0).map((item) => item.type))
  for (const type of [
    'workspace.scan_blocked',
    'workspace.policy_changed',
    'workspace.policy_waiting_approval',
    'workspace.policy_approved',
    'workspace.policy_rejected',
    'workspace.policy_ending_soon',
    'workspace.policy_read_required',
    'workspace.scan_review_assigned',
    'workspace.github_connection_lost',
  ]) assert.ok(types.has(type), `missing demo item for ${type}`)
})
