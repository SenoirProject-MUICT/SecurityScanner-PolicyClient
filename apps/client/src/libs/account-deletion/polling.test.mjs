import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { accountDeletionPollInterval } from './polling.ts'

describe('accountDeletionPollInterval', () => {
  it('keeps checking while cleanup is deleting or delayed', () => {
    assert.equal(accountDeletionPollInterval('deleting', null), 3000)
    assert.equal(accountDeletionPollInterval('delayed', null), 3000)
  })

  it('stops on a completed state or before any answer', () => {
    assert.equal(accountDeletionPollInterval('deleted', null), false)
    assert.equal(accountDeletionPollInterval(undefined, null), false)
  })

  it('stops when the receipt is terminal even though cached deleting data remains', () => {
    assert.equal(accountDeletionPollInterval('deleting', { code: 'receipt_unavailable', status: 404 }), false)
    assert.equal(accountDeletionPollInterval('delayed', { status: 404 }), false)
    assert.equal(accountDeletionPollInterval(undefined, { code: 'receipt_unavailable' }), false)
  })

  it('keeps checking after a temporary failure', () => {
    assert.equal(accountDeletionPollInterval('deleting', { status: 0 }), 3000)
    assert.equal(accountDeletionPollInterval('delayed', { status: 503 }), 3000)
  })
})
