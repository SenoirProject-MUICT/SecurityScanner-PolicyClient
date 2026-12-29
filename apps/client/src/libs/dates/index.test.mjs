import assert from 'node:assert/strict'
import test from 'node:test'
import { monthYearLabel } from './index.ts'

test('Thai month and year labels use the Buddhist calendar year', () => {
  globalThis.document = { documentElement: { lang: 'th' } }
  try {
    assert.equal(monthYearLabel(2025, 11), 'ธันวาคม 2568')
    assert.equal(monthYearLabel(2026, 0), 'มกราคม 2569')
  } finally {
    delete globalThis.document
  }
  assert.equal(monthYearLabel(2025, 11), 'December 2025')
})
