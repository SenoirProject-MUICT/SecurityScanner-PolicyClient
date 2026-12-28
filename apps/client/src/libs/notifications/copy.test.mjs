import test from 'node:test'
import assert from 'node:assert/strict'
import { eventCopy, policyReadNotificationCopy, ruleOrder } from './copy.ts'

test('the workspace rule rows follow the approved design order', () => {
  assert.deepEqual([...ruleOrder], [
    'workspace.scan_blocked',
    'workspace.policy_waiting_approval',
    'workspace.policy_changed',
    'workspace.policy_ending_soon',
    'workspace.github_sync_failed',
    'workspace.member_joined',
    'workspace.member_left',
    'workspace.member_role_changed',
    'workspace.invitation_answered',
    'workspace.github_connection_lost',
  ])
  for (const type of ruleOrder) assert.ok(eventCopy[type]?.label, `missing copy for ${type}`)
})

test('policy read notification copy matches the approved plan word for word', () => {
  assert.equal(
    policyReadNotificationCopy.requestTitle('Using AI tools at work'),
    'Please read “Using AI tools at work” and confirm',
  )
  assert.equal(
    policyReadNotificationCopy.requestBody,
    'Open the policy, read it, then choose “I have read this”.',
  )
  assert.equal(
    policyReadNotificationCopy.reminderTitle('Using AI tools at work'),
    'Reminder: please read “Using AI tools at work”',
  )
  assert.equal(
    policyReadNotificationCopy.requestTitle('   '),
    'Please read “Untitled policy” and confirm',
  )
  assert.equal(
    policyReadNotificationCopy.reminderTitle('  Keep   secrets  '),
    'Reminder: please read “Keep secrets”',
  )
  assert.ok(eventCopy['workspace.policy_read_required']?.label)
})
