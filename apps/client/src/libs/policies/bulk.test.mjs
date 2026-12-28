import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bulkBusyLabel,
  bulkDoneMessage,
  bulkFailureRowText,
  bulkLiveSummary,
  bulkPartialNotice,
  bulkUnknownOutcomeMessage,
  partitionForBulkToggle,
  POLICY_BULK_MAX,
  summarizeBulkResults,
  validateBulkInput,
  withBulkRefreshFailed,
} from './bulk.ts'

test('POLICY_BULK_MAX is 200', () => {
  assert.equal(POLICY_BULK_MAX, 200)
})

test('validateBulkInput rejects empty, over-limit, duplicates, and missing updatedAt on delete', () => {
  assert.throws(() => validateBulkInput({ action: 'delete', items: [] }))
  assert.throws(() =>
    validateBulkInput({
      action: 'activate',
      items: Array.from({ length: 201 }, (_, i) => ({ id: `p-${i}`, updatedAt: '2026-01-01T00:00:00Z' })),
    }),
  )
  assert.throws(() =>
    validateBulkInput({
      action: 'activate',
      items: [
        { id: 'p-1', updatedAt: '2026-01-01T00:00:00Z' },
        { id: 'p-1', updatedAt: '2026-01-01T00:00:00Z' },
      ],
    }),
  )
  assert.throws(() =>
    validateBulkInput({
      action: 'delete',
      items: [{ id: 'p-1' }],
    }),
  )
  assert.doesNotThrow(() =>
    validateBulkInput({
      action: 'delete',
      items: [{ id: 'p-1', updatedAt: '2026-01-01T00:00:00Z' }],
    }),
  )
})

test('partitionForBulkToggle splits eligible, not approved, and already target policies', () => {
  const policies = [
    { id: '1', status: 'active' },
    { id: '2', status: 'inactive' },
    { id: '3', status: 'draft' },
    { id: '4', status: 'pending' },
    { id: '5', status: 'rejected' },
  ]
  const off = partitionForBulkToggle(policies, 'deactivate')
  assert.deepEqual(off.eligible.map((p) => p.id), ['1'])
  assert.deepEqual(off.alreadyTarget.map((p) => p.id), ['2'])
  assert.deepEqual(off.notApproved.map((p) => p.id), ['3', '4', '5'])

  const on = partitionForBulkToggle(policies, 'activate')
  assert.deepEqual(on.eligible.map((p) => p.id), ['2'])
  assert.deepEqual(on.alreadyTarget.map((p) => p.id), ['1'])
  assert.deepEqual(on.notApproved.map((p) => p.id), ['3', '4', '5'])
})

test('summarizeBulkResults separates changed, unchanged, not_found, and failed items', () => {
  const summary = summarizeBulkResults([
    { id: 'a', result: 'changed' },
    { id: 'b', result: 'changed' },
    { id: 'c', result: 'unchanged' },
    { id: 'd', result: 'not_found' },
    { id: 'e', result: 'changed_since_read' },
    { id: 'f', result: 'not_approved' },
    { id: 'g', result: 'failed' },
  ])
  assert.equal(summary.changedCount, 2)
  assert.equal(summary.unchangedCount, 1)
  assert.equal(summary.notFoundCount, 1)
  assert.deepEqual(summary.failed, [
    { id: 'e', result: 'changed_since_read' },
    { id: 'f', result: 'not_approved' },
    { id: 'g', result: 'failed' },
  ])
})

test('copy helpers match the approved plan word for word', () => {
  assert.equal(bulkDoneMessage('activate', 3), '3 policies turned on')
  assert.equal(bulkDoneMessage('activate', 1), '1 policy turned on')
  assert.equal(bulkDoneMessage('deactivate', 3), '3 policies turned off')
  assert.equal(bulkDoneMessage('delete', 3), '3 policies deleted')
  assert.equal(bulkDoneMessage('delete', 2, 1), '2 policies deleted. 1 was already deleted.')

  assert.equal(bulkPartialNotice('delete', 2, 1), '2 deleted. 1 not deleted, still selected.')
  assert.equal(bulkPartialNotice('activate', 0, 2), '2 not turned on, still selected.')
  assert.equal(bulkPartialNotice('deactivate', 1, 1), '1 turned off. 1 not turned off, still selected.')

  assert.equal(bulkLiveSummary('delete', 2, 1), '2 deleted, 1 not deleted')
  assert.equal(bulkLiveSummary('activate', 3, 0), '3 turned on')
  assert.equal(bulkLiveSummary('deactivate', 1, 2), '1 turned off, 2 not turned off')

  assert.equal(bulkFailureRowText('delete', 'changed_since_read'), 'Not deleted: just changed by someone')
  assert.equal(bulkFailureRowText('activate', 'not_approved'), 'Not turned on: needs approval')
  assert.equal(bulkFailureRowText('deactivate', 'not_approved'), 'Not turned off: needs approval')
  assert.equal(bulkFailureRowText('delete', 'failed'), 'Not deleted: Zentra couldn’t save it')

  assert.equal(bulkBusyLabel('delete', 3), 'Deleting 3 policies…')
  assert.equal(bulkBusyLabel('activate', 1), 'Turning on 1 policy…')
  assert.equal(bulkBusyLabel('deactivate', 2), 'Turning off 2 policies…')

  assert.equal(
    bulkUnknownOutcomeMessage('delete', 3),
    'Some of the 3 policies may be deleted. We loaded the list again. Check it first.',
  )
  assert.equal(
    bulkUnknownOutcomeMessage('activate', 1),
    'The policy may be turned on. We loaded the list again. Check it first.',
  )
  assert.equal(
    bulkUnknownOutcomeMessage('delete', 3, true),
    'Some of the 3 policies may be deleted. We couldn’t load the list again. Refresh the page to check.',
  )
  assert.equal(
    bulkUnknownOutcomeMessage('activate', 1, true),
    'The policy may be turned on. We couldn’t load the list again. Refresh the page to check.',
  )
})

test('withBulkRefreshFailed never adds a second full stop', () => {
  assert.equal(
    withBulkRefreshFailed(bulkDoneMessage('delete', 0, 2)),
    'Those policies were already deleted. Couldn’t refresh the list.',
  )
  assert.equal(
    withBulkRefreshFailed(bulkDoneMessage('delete', 0, 1)),
    'That policy was already deleted. Couldn’t refresh the list.',
  )
  assert.equal(
    withBulkRefreshFailed(bulkDoneMessage('activate', 0, 0)),
    'Those policies were already on. Couldn’t refresh the list.',
  )
  assert.equal(
    withBulkRefreshFailed(bulkDoneMessage('delete', 2, 1)),
    '2 policies deleted. 1 was already deleted. Couldn’t refresh the list.',
  )
  assert.equal(
    withBulkRefreshFailed(bulkDoneMessage('activate', 3)),
    '3 policies turned on. Couldn’t refresh the list.',
  )
})
