import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkLocales } from './locale-check.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LOCALES = path.join(HERE, 'locales')
const CLI = path.join(HERE, 'check-locales.mjs')

function withLocales(files, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-check-'))
  try {
    for (const [relative, content] of Object.entries(files)) {
      const full = path.join(root, relative)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
    }
    return run(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('the real en and th locale files pass and cover every key', () => {
  const result = checkLocales(LOCALES)

  assert.deepEqual(result.errors, [])
  assert.equal(result.ok, true)
  assert.deepEqual(result.namespaces, ['common', 'errors', 'policies', 'reviews', 'settings'])
  assert.ok(result.keyCount > 0)
  assert.equal(result.coverage, 100)
})

test('a key missing from Thai is reported', () => {
  withLocales({
    'en/common.json': { appName: 'Zentra', actions: { save: 'Save' } },
    'th/common.json': { appName: 'Zentra' },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /th\/common\.json/)
    assert.match(result.errors[0], /actions\.save/)
    assert.match(result.errors[0], /missing/)
  })
})

test('a Thai-only key is reported as missing from English', () => {
  withLocales({
    'en/common.json': { appName: 'Zentra' },
    'th/common.json': { appName: 'Zentra', extra: 'เพิ่ม' },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /en\/common\.json/)
    assert.match(result.errors[0], /extra/)
    assert.match(result.errors[0], /missing/)
  })
})

test('mismatched interpolation placeholders are reported on nested keys', () => {
  withLocales({
    'en/common.json': { nested: { greeting: 'Hello {{name}}, {{count}} left' } },
    'th/common.json': { nested: { greeting: 'สวัสดี {{name}}' } },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /th\/common\.json/)
    assert.match(result.errors[0], /nested\.greeting/)
    assert.match(result.errors[0], /placeholders differ/)
    assert.match(result.errors[0], /\{\{count\}\}/)
  })
})

test('extra placeholders in Thai are reported too', () => {
  withLocales({
    'en/common.json': { greeting: 'Hello {{name}}' },
    'th/common.json': { greeting: 'สวัสดี {{name}} {{title}}' },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /\{\{title\}\}/)
  })
})

test('placeholders match across spacing and repetition', () => {
  withLocales({
    'en/common.json': { greeting: '{{ name }} said hi to {{name}}' },
    'th/common.json': { greeting: '{{name}} ทักทาย {{ name }}' },
  }, (root) => {
    const result = checkLocales(root)
    assert.deepEqual(result.errors, [])
    assert.equal(result.ok, true)
    assert.equal(result.coverage, 100)
  })
})

test('empty strings and non-string values are reported', () => {
  withLocales({
    'en/common.json': { blank: '   ', count: 3, nested: { ok: 'Ok' } },
    'th/common.json': { blank: 'ว่าง', count: 'สาม', nested: { ok: '' } },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, 3)
    assert.ok(result.errors.some((error) => /en\/common\.json.*blank.*empty/.test(error)))
    assert.ok(result.errors.some((error) => /en\/common\.json.*count.*string/.test(error)))
    assert.ok(result.errors.some((error) => /th\/common\.json.*nested\.ok.*empty/.test(error)))
  })
})

test('invalid JSON and missing namespace files are reported', () => {
  withLocales({
    'en/common.json': { appName: 'Zentra' },
    'th/common.json': '{ "appName": ',
    'en/policies.json': { title: 'Policies' },
    'th/reviews.json': { title: 'การตรวจสอบความปลอดภัย' },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => /th\/common\.json.*invalid JSON/.test(error)))
    assert.ok(result.errors.some((error) => /th\/policies\.json.*missing file/.test(error)))
    assert.ok(result.errors.some((error) => /en\/reviews\.json.*missing file/.test(error)))
  })
})

test('English keys still count in coverage when a Thai namespace file is missing', () => {
  withLocales({
    'en/common.json': { a: 'A', b: 'B' },
    'th/common.json': { a: 'ก' },
    'en/policies.json': { c: 'C' },
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.keyCount, 3)
    assert.equal(result.translated, 1)
    assert.equal(result.coverage, 33)
    assert.ok(result.errors.some((error) => /th\/policies\.json.*missing file/.test(error)))
    assert.ok(result.errors.some((error) => /th\/common\.json.*missing key "b"/.test(error)))
  })
})

test('English keys count as untranslated when the Thai JSON is malformed', () => {
  withLocales({
    'en/common.json': { a: 'A', b: 'B' },
    'th/common.json': '{ "a": ',
  }, (root) => {
    const result = checkLocales(root)
    assert.equal(result.ok, false)
    assert.equal(result.keyCount, 2)
    assert.equal(result.translated, 0)
    assert.equal(result.coverage, 0)
    assert.ok(result.errors.some((error) => /th\/common\.json.*invalid JSON/.test(error)))
  })
})

test('the CLI passes on the real files and fails on broken ones', () => {
  const good = spawnSync(process.execPath, [CLI], { encoding: 'utf8' })
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /Thai coverage 100%/)

  withLocales({
    'en/common.json': { title: 'Hello {{name}}' },
    'th/common.json': { title: 'สวัสดี' },
  }, (root) => {
    const bad = spawnSync(process.execPath, [CLI, root], { encoding: 'utf8' })
    assert.equal(bad.status, 1)
    assert.match(bad.stdout + bad.stderr, /placeholders differ/)
  })
})

test('the Thai locale files follow the approved glossary and state words', () => {
  const thDir = path.join(LOCALES, 'th')
  const flatten = (value, out = []) => {
    if (typeof value === 'string') out.push(value)
    else if (value && typeof value === 'object') for (const child of Object.values(value)) flatten(child, out)
    return out
  }
  const values = fs.readdirSync(thDir).filter((name) => name.endsWith('.json')).sort()
    .flatMap((name) => flatten(JSON.parse(fs.readFileSync(path.join(thDir, name), 'utf8'))))
  const joined = values.join('\n')

  for (const term of ['เจ้าของแพลตฟอร์ม', 'การตรวจสอบความปลอดภัย', 'สแกนไม่สำเร็จ', 'branch']) {
    assert.ok(joined.includes(term), `glossary term missing: ${term}`)
  }
  for (const wrong of ['ผู้ดูแลแพลตฟอร์ม', 'เจ้าของระบบ', 'สาขา']) {
    assert.ok(!joined.includes(wrong), `glossary violation: ${wrong}`)
  }

  const policies = JSON.parse(fs.readFileSync(path.join(thDir, 'policies.json'), 'utf8'))
  assert.deepEqual(policies.status.word, {
    on: 'เปิด',
    off: 'ปิด',
    starts: 'เริ่ม',
    ended: 'สิ้นสุดแล้ว',
    draft: 'ฉบับร่าง',
    waiting: 'รอการอนุมัติ',
    sentBack: 'ส่งกลับแก้ไข',
    offOrEnded: 'ปิดหรือสิ้นสุดแล้ว',
    startsOn: 'เริ่ม {{date}}',
  })
})
