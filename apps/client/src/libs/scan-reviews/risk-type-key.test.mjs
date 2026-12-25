import test from 'node:test'
import assert from 'node:assert/strict'
import { isRiskTypeKey, riskTypeKey } from './risk-type-key.ts'

const valid = (name) => {
  const made = riskTypeKey(name)
  assert.ok(isRiskTypeKey(made), `${JSON.stringify(name)} gave the invalid value ${JSON.stringify(made)}`)
  return made
}

test('a name that already gave a valid key keeps it', () => {
  const kept = [
    ['Licence violation', 'licence-violation'],
    ['  PII  ', 'pii'],
    ['Data (exfiltration) / v2', 'data-exfiltration-v2'],
    ['Café', 'cafe'],
    ['Cafés', 'cafe-s'],
    ['Résumé leak', 're-sume-leak'],
    ['Brand™ misuse', 'brand-misuse'],
    ['Ｆｕｌｌ width', 'full-width'],
    ['Rocket 🚀 launch', 'rocket-launch'],
  ]
  for (const [name, expected] of kept) assert.equal(valid(name), expected, name)
})

test('a name that starts with a number gets a prefix', () => {
  assert.equal(valid('2FA bypass'), 'risk-2fa-bypass')
  assert.equal(valid('404'), 'risk-404')
})

test('names whose letters are not a-z stay apart', () => {
  const names = ['PII', 'ข้อมูล PII', 'ความลับ PII', 'ข้อมูลรั่วไหล', 'กิ', 'กุ', '数据泄露', '๒', 'Straße', 'Stra e', '2FA ข้าม']
  assert.equal(new Set(names.map(valid)).size, names.length)
  assert.match(valid('ข้อมูลรั่วไหล'), /^risk-[0-9a-f]{8}$/)
  assert.match(valid('ข้อมูล PII'), /^pii-[0-9a-f]{8}$/)
  assert.match(valid('2FA ข้าม'), /^risk-2fa-[0-9a-f]{8}$/)
})

test('the same name typed again gives the same result', () => {
  assert.equal(valid('  ข้อมูล   PII '), valid('ข้อมูล pii'))
  assert.equal(valid('Привет'), valid('ПРИВЕТ'))
})

test('cutting to 64 characters leaves no trailing hyphen and keeps the hash', () => {
  assert.equal(valid(`${'a'.repeat(63)} b`), 'a'.repeat(63))
  assert.equal(valid('1'.repeat(80)).length, 64)
  const first = valid(`${'a'.repeat(54)} bbbb ข`)
  const second = valid(`${'a'.repeat(54)} bbbb ค`)
  assert.match(first, /^a{54}-[0-9a-f]{8}$/)
  assert.notEqual(first, second)
})

test('a name with no letter or number gives nothing', () => {
  for (const name of ['', '   ', '!!!', '---', '🚀🔥', '™', '\u0e49']) assert.equal(riskTypeKey(name), '', JSON.stringify(name))
})
