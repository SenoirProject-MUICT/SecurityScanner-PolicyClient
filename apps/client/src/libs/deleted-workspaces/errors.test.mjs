import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { classifyRestoreError, restoreErrorMessage } from './errors.ts'

describe('classifyRestoreError', () => {
  it('maps the server answers a restore can get', () => {
    assert.equal(classifyRestoreError({ status: 410, code: 'restore_window_closed' }), 'window_closed')
    assert.equal(classifyRestoreError({ status: 409, code: 'revision_conflict' }), 'revision_conflict')
    assert.equal(classifyRestoreError({ status: 409, code: 'already_active' }), 'already_active')
    assert.equal(classifyRestoreError({ status: 404, code: 'not_found' }), 'not_found')
    assert.equal(classifyRestoreError({ status: 422, code: 'invalid_name' }), 'invalid_name')
    assert.equal(classifyRestoreError({ status: 429, code: 'rate_limited' }), 'rate_limited')
    assert.equal(classifyRestoreError({ status: 0 }), 'offline')
    assert.equal(classifyRestoreError({ status: 500 }), 'generic')
    assert.equal(classifyRestoreError(null), 'generic')
  })
})

describe('restoreErrorMessage', () => {
  const messages = {
    window_closed: 'The 30-day restore window for this workspace has closed.',
    revision_conflict: 'This workspace changed before it could be restored. Refresh and try again.',
    already_active: 'This workspace is already active.',
    not_found: 'This workspace could not be found.',
    invalid_name: 'Enter a workspace name up to 100 characters.',
    rate_limited: 'Try again later.',
    offline: 'Check your connection and try again.',
    generic: 'Could not restore the workspace. Try again.',
  }

  it('uses the fixed copy for known failures and the server message for unknown ones', () => {
    assert.equal(restoreErrorMessage('window_closed', 'ignored', messages), messages.window_closed)
    assert.equal(restoreErrorMessage('generic', 'Server exploded.', messages), 'Server exploded.')
    assert.equal(restoreErrorMessage('generic', '', messages), messages.generic)
  })
})
