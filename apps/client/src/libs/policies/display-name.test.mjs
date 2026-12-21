import test from 'node:test'
import assert from 'node:assert/strict'
import { formatPolicyDisplayName } from './display-name.ts'

test('formats only the first non-whitespace character of a policy name', () => {
  assert.equal(formatPolicyDisplayName('test policies'), 'Test policies')
  assert.equal(formatPolicyDisplayName('Test policies'), 'Test policies')
  assert.equal(formatPolicyDisplayName('require SQL params'), 'Require SQL params')
  assert.equal(formatPolicyDisplayName('OWASP A03'), 'OWASP A03')
  assert.equal(formatPolicyDisplayName('  test policies'), '  Test policies')
  assert.equal(formatPolicyDisplayName('\t\u00A0équipe API'), '\t\u00A0Équipe API')
  assert.equal(formatPolicyDisplayName(''), '')
  assert.equal(formatPolicyDisplayName(' \t'), ' \t')
  assert.equal(formatPolicyDisplayName('ทดสอบนโยบาย'), 'ทดสอบนโยบาย')
  assert.equal(formatPolicyDisplayName('𐐨 policy'), '𐐀 policy')
})
