import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'
import {
  createSessionGuard,
  isMatchingSessionToken,
  readTokenSessionIdentity,
} from './session-identity.ts'

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.signature`
}

const LOGIN_A_1 = makeJwt({ sub: 'user-a', session_id: 'sess-1', exp: 1000 })
const LOGIN_A_2 = makeJwt({ sub: 'user-a', session_id: 'sess-1', exp: 2000 })
const LOGIN_A_NEW_SESSION = makeJwt({ sub: 'user-a', session_id: 'sess-2', exp: 2000 })
const LOGIN_B = makeJwt({ sub: 'user-b', session_id: 'sess-1', exp: 2000 })

test('reads sub and session_id from base64url JWT payloads', () => {
  const id = readTokenSessionIdentity(makeJwt({ sub: 'user-a+~', session_id: 'sess/1-é', exp: 1000 }))
  assert.deepEqual(id, { sub: 'user-a+~', sessionId: 'sess/1-é' })
})

test('rejects unreadable tokens or missing sub/session_id claims', () => {
  assert.equal(readTokenSessionIdentity('opaque-token'), null)
  assert.equal(readTokenSessionIdentity('a.not-json.c'), null)
  assert.equal(readTokenSessionIdentity(makeJwt({ sub: 'user-a' })), null)
  assert.equal(readTokenSessionIdentity(makeJwt({ session_id: 'sess-1' })), null)
  assert.equal(readTokenSessionIdentity(makeJwt({ sub: '', session_id: 'sess-1' })), null)
  assert.equal(readTokenSessionIdentity(makeJwt({ sub: 'user-a', session_id: '' })), null)
})

test('isMatchingSessionToken accepts refreshed token of same login and rejects others', () => {
  assert.equal(isMatchingSessionToken(LOGIN_A_1, LOGIN_A_1), true)
  assert.equal(isMatchingSessionToken(LOGIN_A_1, LOGIN_A_2), true)
  assert.equal(isMatchingSessionToken(LOGIN_A_1, LOGIN_B), false)
  assert.equal(isMatchingSessionToken(LOGIN_A_1, LOGIN_A_NEW_SESSION), false)
  assert.equal(isMatchingSessionToken(LOGIN_A_1, 'opaque-other'), false)
  assert.equal(isMatchingSessionToken('opaque-a', 'opaque-b'), false)
  assert.equal(isMatchingSessionToken('opaque-a', 'opaque-b', 'opaque-b'), true)
  assert.equal(isMatchingSessionToken(makeJwt({ sub: 'user-a', exp: 1000 }), makeJwt({ sub: 'user-a', exp: 2000 })), false)
})

test('refresh in another tab during loading keeps the same login signed in', () => {
  let storedToken = LOGIN_A_1
  const guard = createSessionGuard(() => storedToken)
  const snapshot = guard.capture()
  assert.ok(snapshot)

  storedToken = LOGIN_A_2
  const stayedSame = guard.handleStorageChange(LOGIN_A_1, LOGIN_A_2)
  assert.equal(stayedSame, true)
  assert.equal(guard.isSame(snapshot), true)
})

test('sign-out in another tab during loading ends the session and blocks late results', () => {
  let storedToken = LOGIN_A_1
  const guard = createSessionGuard(() => storedToken)
  const snapshot = guard.capture()

  storedToken = null
  const stayedSame = guard.handleStorageChange(LOGIN_A_1, null)
  assert.equal(stayedSame, false)
  assert.equal(guard.isSame(snapshot), false)

  // Even if someone later writes a token with identical claims, the bumped epoch blocks the late reply.
  storedToken = LOGIN_A_1
  assert.equal(guard.isSame(snapshot), false)
})

test('another account or new login in another tab during loading ends the old session', () => {
  let storedToken = LOGIN_A_1
  const guard = createSessionGuard(() => storedToken)
  const snapshot = guard.capture()

  storedToken = LOGIN_B
  assert.equal(guard.handleStorageChange(LOGIN_A_1, LOGIN_B), false)
  assert.equal(guard.isSame(snapshot), false)

  const guard2 = createSessionGuard(() => storedToken)
  storedToken = LOGIN_A_1
  const snap2 = guard2.capture()
  storedToken = LOGIN_A_NEW_SESSION
  assert.equal(guard2.handleStorageChange(LOGIN_A_1, LOGIN_A_NEW_SESSION), false)
  assert.equal(guard2.isSame(snap2), false)
})

test('malformed or missing claims on cross-tab token change are treated as a different session', () => {
  let storedToken = LOGIN_A_1
  const guard = createSessionGuard(() => storedToken)
  const snapshot = guard.capture()

  const badToken = makeJwt({ sub: 'user-a' })
  storedToken = badToken
  assert.equal(guard.handleStorageChange(LOGIN_A_1, badToken), false)
  assert.equal(guard.isSame(snapshot), false)
})

test('same-tab opaque token renewal stays valid while explicit save bumps epoch', () => {
  let storedToken = 'initial'
  const guard = createSessionGuard(() => storedToken)
  const snapshot = guard.capture()

  storedToken = 'renewed'
  guard.recordSave('renewed', { isRefresh: true })
  assert.equal(guard.isSame(snapshot), true)

  storedToken = 'new-login'
  guard.recordSave('new-login', { isRefresh: false })
  assert.equal(guard.isSame(snapshot), false)
})

for (const [change, currentToken, expected] of [
  ['sign-out', null, false],
  ['another account', LOGIN_B, false],
  ['another login for the same account', LOGIN_A_NEW_SESSION, false],
  ['renewal of the same login', LOGIN_A_2, true],
]) {
  test(`a pending refresh sees ${change} before the storage event arrives`, () => {
    let storedToken = LOGIN_A_1
    const guard = createSessionGuard(() => storedToken)
    const snapshot = guard.capture()

    storedToken = currentToken
    assert.equal(guard.isSame(snapshot), expected)
  })
}

test('checks the bearer selected for a request against the displayed login', () => {
  const guard = createSessionGuard(() => LOGIN_A_1)
  const displayed = guard.capture()

  assert.equal(guard.isSame(displayed, LOGIN_A_2), true)
  assert.equal(guard.isSame(displayed, LOGIN_B), false)
  assert.equal(guard.isSame(displayed, null), false)
})
