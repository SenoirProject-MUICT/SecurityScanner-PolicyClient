import test from 'node:test'
import assert from 'node:assert/strict'
import { eventCopy, policyReadNotificationCopy } from './copy.ts'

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
