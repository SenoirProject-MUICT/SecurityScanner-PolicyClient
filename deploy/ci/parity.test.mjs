import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authDifferences, rightsDifferences } from './parity.mjs'

test('database comparison is order independent and catches changes in either direction', () => {
  for (const kind of ['schema', 'table', 'sequence', 'function', 'default', 'rls', 'policy']) {
    const row = [kind, 'public', 'authenticated', 'example', 'before']
    const changed = [...row.slice(0, -1), 'after']
    const other = [kind, 'auth', 'anon', 'another']
    assert.deepEqual(rightsDifferences([row, other], [other, row]), [])
    assert.deepEqual(rightsDifferences([row], []), [kind + ' public: 1 CLI only, 0 server only'])
    assert.deepEqual(rightsDifferences([], [row]), [kind + ' public: 0 CLI only, 1 server only'])
    assert.deepEqual(rightsDifferences([row], [changed]), [kind + ' public: 1 CLI only, 1 server only'])
  }
})

test('only the planned transition from CLI defaults to KAN-86 settings is allowed', () => {
  const current = 'GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD'
  const cli = { GOTRUE_DISABLE_SIGNUP: 'false', GOTRUE_JWT_EXP: '3600', [current]: 'false' }
  const server = { ...cli, GOTRUE_JWT_EXP: '600', [current]: 'true' }
  assert.deepEqual(authDifferences(cli, server), [])
  assert.deepEqual(authDifferences(server, server), [])
  assert.deepEqual(authDifferences(cli, cli), ['GOTRUE_JWT_EXP', current])
  assert.deepEqual(authDifferences({ ...cli, GOTRUE_JWT_EXP: '900' }, server), ['GOTRUE_JWT_EXP'])
  assert.deepEqual(authDifferences(cli, { ...server, GOTRUE_DISABLE_SIGNUP: 'true' }), ['GOTRUE_DISABLE_SIGNUP'])
  assert.deepEqual(authDifferences(cli, { ...server, GOTRUE_DISABLE_SIGNUP: undefined }), ['GOTRUE_DISABLE_SIGNUP'])
})
