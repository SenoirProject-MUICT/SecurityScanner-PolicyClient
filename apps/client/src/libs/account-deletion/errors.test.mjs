import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { classifyAccountDeletionError, isTotpCode, looksLikeBackupCode, parseDeletionBlockers } from './errors.ts'

describe('parseDeletionBlockers', () => {
  it('keeps valid platform and workspace blockers and drops malformed rows', () => {
    assert.deepEqual(parseDeletionBlockers([
      { kind: 'platform_owner' },
      { kind: 'workspace_owner', workspaceId: 'ws-1', name: 'Atlas', state: 'active' },
      { kind: 'workspace_owner', workspaceId: 'ws-2', name: 'Harbor', state: 'deleted' },
      { kind: 'workspace_owner', workspaceId: 'ws-3', name: 'Studio', state: 'purging' },
      { kind: 'workspace_owner', workspaceId: 'ws-4', name: 'Bad', state: 'weird' },
      { kind: 'workspace_owner', name: 'No id' },
      { kind: 'other' },
      null,
      'x',
    ]), [
      { kind: 'platform_owner' },
      { kind: 'workspace_owner', workspaceId: 'ws-1', name: 'Atlas', state: 'active' },
      { kind: 'workspace_owner', workspaceId: 'ws-2', name: 'Harbor', state: 'deleted' },
      { kind: 'workspace_owner', workspaceId: 'ws-3', name: 'Studio', state: 'purging' },
      // An unknown state still blocks deletion; only its state becomes unknown.
      { kind: 'workspace_owner', workspaceId: 'ws-4', name: 'Bad', state: null },
    ])
  })

  it('returns an empty list for anything that is not an array', () => {
    assert.deepEqual(parseDeletionBlockers(undefined), [])
    assert.deepEqual(parseDeletionBlockers({ blockers: [] }), [])
  })
})

describe('classifyAccountDeletionError', () => {
  it('names the confirmation failures the dialog acts on', () => {
    assert.equal(classifyAccountDeletionError({ status: 400, code: 'current_password_incorrect', message: 'Current password is incorrect.' }).kind, 'password')
    assert.equal(classifyAccountDeletionError({ status: 403, code: 'proof_required', message: 'Two-step verification is required.' }).kind, 'mfa_required')
    assert.equal(classifyAccountDeletionError({ status: 422, code: 'mfa_code_invalid' }).kind, 'mfa_invalid')
    assert.equal(classifyAccountDeletionError({ status: 409, code: 'revision_conflict' }).kind, 'revision')
    assert.equal(classifyAccountDeletionError({ status: 409, code: 'deletion_in_progress' }).kind, 'in_progress')
    assert.equal(classifyAccountDeletionError({ status: 429, code: 'rate_limited' }).kind, 'rate_limited')
  })

  it('carries the updated blocker summary from a 409 owner_transfer_required answer', () => {
    const failure = classifyAccountDeletionError({
      status: 409,
      code: 'owner_transfer_required',
      message: 'Transfer platform and workspace ownership before deleting your account.',
      body: { blockers: [{ kind: 'workspace_owner', workspaceId: 'ws-1', name: 'Atlas', state: 'active' }], revision: 9 },
    })
    assert.equal(failure.kind, 'blockers')
    assert.deepEqual(failure.blockers, [{ kind: 'workspace_owner', workspaceId: 'ws-1', name: 'Atlas', state: 'active' }])
    assert.equal(failure.revision, 9)
  })

  it('keeps unknown errors generic and preserves their message', () => {
    const failure = classifyAccountDeletionError({ status: 500, message: 'Server error.' })
    assert.equal(failure.kind, 'generic')
    assert.equal(failure.message, 'Server error.')
    assert.equal(classifyAccountDeletionError(null).kind, 'generic')
  })
})

describe('code field helpers', () => {
  it('recognises a six-digit authenticator code', () => {
    assert.equal(isTotpCode('123456'), true)
    assert.equal(isTotpCode(' 123456 '), true)
    assert.equal(isTotpCode('12345'), false)
    assert.equal(isTotpCode('12345a'), false)
    assert.equal(isTotpCode(''), false)
  })

  it('recognises a backup-code shape so the dialog can explain it cannot authorize deletion', () => {
    assert.equal(looksLikeBackupCode('DEMO-2831-AZ'), true)
    assert.equal(looksLikeBackupCode('ABCD-EFGH'), true)
    assert.equal(looksLikeBackupCode('123456'), false)
    assert.equal(looksLikeBackupCode('hello world'), false)
    assert.equal(looksLikeBackupCode(''), false)
  })
})
