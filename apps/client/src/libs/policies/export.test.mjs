import test from 'node:test'
import assert from 'node:assert/strict'
import {
  POLICY_EXPORT_MAX_POLICIES,
  buildExportBody,
  classifyExportError,
  exportDoneMessage,
  formatPolicyExportFilename,
  parseExportCount,
  verifyExportComplete,
} from './export.ts'
import { filenameFromContentDisposition } from '../api/download.ts'

test('buildExportBody omits policyIds for full workspace export and keeps localDate', () => {
  const full = buildExportBody({ localDate: '2026-12-27' })
  assert.deepEqual(full, { localDate: '2026-12-27' })
  assert.equal('policyIds' in full, false)

  const filtered = buildExportBody({ policyIds: ['id-1', 'id-2'], localDate: '2026-12-27' })
  assert.deepEqual(filtered, { policyIds: ['id-1', 'id-2'], localDate: '2026-12-27' })

  const noDate = buildExportBody({})
  assert.deepEqual(noDate, {})
})

test('parseExportCount parses only non-negative whole numbers', () => {
  assert.equal(parseExportCount('0'), 0)
  assert.equal(parseExportCount('12'), 12)
  assert.equal(parseExportCount(' 500 '), 500)
  assert.equal(parseExportCount(null), null)
  assert.equal(parseExportCount(undefined), null)
  assert.equal(parseExportCount(''), null)
  assert.equal(parseExportCount('-1'), null)
  assert.equal(parseExportCount('1.5'), null)
  assert.equal(parseExportCount('12 policies'), null)
})

test('verifyExportComplete checks exact End of file trailer and matching policy count', () => {
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 1 policy.\n', 1), true)
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 12 policies.\n', 12), true)
  // Cut off before end
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 12 poli', 12), false)
  // Count mismatch
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 11 policies.\n', 12), false)
  // Wrong singular/plural
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 1 policies.\n', 1), false)
  // Missing trailing separator or newline
  assert.equal(verifyExportComplete('# Policies\nEnd of file: 1 policy.\n', 1), false)
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 1 policy.', 1), false)
  // Zero or negative expected count
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 0 policies.\n', 0), false)
  // Extra trailing text after marker (corrupted/injected)
  assert.equal(verifyExportComplete('# Policies\n\n---\n\nEnd of file: 1 policy.\nextra', 1), false)
})

test('exportDoneMessage matches approved wording for singular, plural, and missing policies', () => {
  assert.equal(exportDoneMessage(1, 0), 'Export ready. 1 policy in one file.')
  assert.equal(exportDoneMessage(12, 0), 'Export ready. 12 policies in one file.')
  assert.equal(exportDoneMessage(11, 1), 'Export ready. 11 policies in one file. 1 was deleted.')
  assert.equal(exportDoneMessage(10, 2), 'Export ready. 10 policies in one file. 2 were deleted.')
})

test('filenameFromContentDisposition safely extracts a plain filename', () => {
  assert.equal(
    filenameFromContentDisposition('attachment; filename="zentra-policies-acme-2026-12-27.md"', 'fallback.md'),
    'zentra-policies-acme-2026-12-27.md',
  )
  assert.equal(
    filenameFromContentDisposition('attachment; filename=zentra-policies.md', 'fallback.md'),
    'zentra-policies.md',
  )
  assert.equal(
    filenameFromContentDisposition('attachment; filename="../../evil.md"', 'fallback.md'),
    'evil.md',
  )
  assert.equal(filenameFromContentDisposition(null, 'fallback.md'), 'fallback.md')
  assert.equal(filenameFromContentDisposition('attachment', 'fallback.md'), 'fallback.md')
})

test('formatPolicyExportFilename matches backend slug rules', () => {
  assert.equal(formatPolicyExportFilename('Northwind Security', '2026-12-27'), 'zentra-policies-northwind-security-2026-12-27.md')
  assert.equal(formatPolicyExportFilename('  !!!  ', '2026-12-27'), 'zentra-policies-2026-12-27.md')
})

test('classifyExportError distinguishes both 413 causes, 429, 403, 404, offline, incomplete, and generic errors', () => {
  const tooManyPolicies = classifyExportError({
    status: 413,
    message: '612 policies match. One file holds up to 500. Add a filter, or select the policies you need.',
  })
  assert.equal(tooManyPolicies.kind, 'too_many_policies')
  assert.equal(tooManyPolicies.title, 'Too many policies for one file')
  assert.match(tooManyPolicies.detail, new RegExp(`up to ${POLICY_EXPORT_MAX_POLICIES}`))

  const tooManyHistory = classifyExportError({
    status: 413,
    message: 'These policies have more than 10000 history entries. Add a filter, or select fewer policies.',
  })
  assert.equal(tooManyHistory.kind, 'too_many_history')
  assert.equal(tooManyHistory.title, 'Too much history for one file')
  assert.match(tooManyHistory.detail, /history entries/i)

  const rateLimited = classifyExportError({ status: 429, message: 'Too many exports.', retryAfterSeconds: 310 })
  assert.equal(rateLimited.kind, 'rate_limited')
  assert.equal(rateLimited.message, 'You can export again in 6 minutes.')

  const rateLimitedOneMin = classifyExportError({ status: 429, message: 'Too many exports.', retryAfterSeconds: 10 })
  assert.equal(rateLimitedOneMin.message, 'You can export again in 1 minute.')

  const forbidden = classifyExportError({ status: 403, message: 'Only security admins and owners can export policies.' })
  assert.equal(forbidden.kind, 'forbidden')
  assert.equal(forbidden.message, 'You can’t export policies any more. Ask the workspace owner.')

  const missing = classifyExportError({ status: 404, message: 'These policies are no longer in this workspace. Reload the list.' })
  assert.equal(missing.kind, 'empty')
  assert.equal(missing.message, 'These policies are no longer in this workspace. Reload the list.')

  const offline = classifyExportError({ status: 0, message: 'Could not reach Zentra. Check your connection and try again.' })
  assert.equal(offline.kind, 'offline')
  assert.equal(offline.message, 'Could not reach Zentra. Check your connection and try again.')

  const cutShort = classifyExportError({ status: 409, reason: 'incomplete', message: 'The export was cut short. Nothing was saved. Try again.' })
  assert.equal(cutShort.kind, 'incomplete')
  assert.equal(cutShort.message, 'The export was cut short. Nothing was saved. Try again.')

  const unknown = classifyExportError(new Error('Boom'))
  assert.equal(unknown.kind, 'unknown')
  assert.equal(unknown.message, 'The file couldn’t be prepared. Nothing was exported.')
})
