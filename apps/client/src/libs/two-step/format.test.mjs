import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clearPendingSignIn,
  formatBackupCodesFile,
  formatBangkokDateTime,
  formatRemainingCountdown,
  formatSetupKey,
  getPendingSignIn,
  isValidTotpCode,
  normalizeBackupCode,
  normalizeTotpCode,
  setPendingSignIn,
} from './format.ts'

test('formatSetupKey groups base32 keys in blocks of four', () => {
  assert.equal(formatSetupKey('jbswy3dp ehpk3pxp'), 'JBSW Y3DP EHPK 3PXP')
  assert.equal(formatSetupKey('DEMO'), 'DEMO')
})

test('normalizeTotpCode and isValidTotpCode enforce 6 digits', () => {
  assert.equal(normalizeTotpCode('12 34-56ab'), '123456')
  assert.equal(isValidTotpCode('123456'), true)
  assert.equal(isValidTotpCode('12345'), false)
  assert.equal(normalizeBackupCode('  demo-2831-az '), 'DEMO-2831-AZ')
})

test('formatBackupCodesFile includes header and each code', () => {
  const text = formatBackupCodesFile(['DEMO-1111-AA', 'DEMO-2222-BB'])
  assert.match(text, /Zentra backup codes/)
  assert.match(text, /DEMO-1111-AA/)
  assert.match(text, /DEMO-2222-BB/)
})

test('formatBangkokDateTime renders ICT suffix and formatRemainingCountdown clamps to zero', () => {
  const label = formatBangkokDateTime('2026-12-31T07:00:00Z', 'en-GB')
  assert.match(label, /14:00 ICT$/)
  assert.equal(formatRemainingCountdown('2026-12-31T07:00:00Z', new Date('2026-12-31T06:58:55Z').getTime()), '00:01:05')
  assert.equal(formatRemainingCountdown('2026-12-31T07:00:00Z', new Date('2026-12-31T07:05:00Z').getTime()), '00:00:00')
})

test('pending sign-in state stays in memory and clears cleanly', () => {
  setPendingSignIn({ step: 'mfa', pendingToken: 'a'.repeat(64), expiresAt: '2026-12-31T07:05:00Z', methods: ['totp', 'backup_code'] })
  assert.equal(getPendingSignIn()?.step, 'mfa')
  clearPendingSignIn()
  assert.equal(getPendingSignIn(), null)
})
