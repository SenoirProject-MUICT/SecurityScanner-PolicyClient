import assert from 'node:assert/strict'
import { rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, release, releaseFolder } from './fixtures.mjs'
import { assertInstallable, checkFiles, parseRelease } from './release.mjs'

const parse = changes => parseRelease(JSON.stringify(release(changes)))
const refused = code => error => error.code === code

test('a complete release.json is read', () => {
  assert.equal(parse().version, '1.4.0')
})

test('a newer format is refused with a clear message', () => {
  assert.throws(() => parse({ format: 2 }), refused('newer-format'))
  assert.throws(() => parse({ format: 2, images: 'anything' }), /newer Zentra/)
})

test('anything else that is not the expected shape is refused', () => {
  const good = release()
  for (const changes of [
    { format: '1' }, { version: '1.4' }, { version: '01.4.0' }, { tag: 'v1.4.1' }, { commit: 'main' },
    { minimumFrom: undefined }, { postgres: '17; rm' },
    { images: { ...good.images, api: 'ghcr.io/example/api:latest' } },
    { images: { ...good.images, api: undefined } },
    { images: { ...good.images, api: `ghcr.io/a b@sha256:${'a'.repeat(64)}` } },
    { images: { ...good.images, api: `\${HOME}@sha256:${'a'.repeat(64)}` } },
    { files: { ...good.files, '../etc/passwd': 'a'.repeat(64) } },
    { files: { ...good.files, '/etc/passwd': 'a'.repeat(64) } },
    { files: { ...good.files, 'compose.yml': undefined } },
    { files: { ...good.files, 'router/Caddyfile': 'short' } },
    { migrations: { 'x.sql\n': 'a'.repeat(64) } },
    { migrations: [] },
  ]) {
    assert.throws(() => parse(changes), refused('bad-release'), JSON.stringify(changes))
  }
  for (const text of ['', '[]', 'null', '{']) assert.throws(() => parseRelease(text), refused('bad-release'))
})

test('an older or the same version is refused', () => {
  const next = release()
  assert.doesNotThrow(() => assertInstallable(next, {}))
  assert.doesNotThrow(() => assertInstallable(next, { installed: '1.3.9' }))
  assert.throws(() => assertInstallable(next, { installed: '1.4.1' }), refused('older-version'))
  assert.throws(() => assertInstallable(next, { installed: '1.10.0' }), refused('older-version'))
  assert.throws(() => assertInstallable(next, { installed: '1.4.0' }), refused('older-version'))
  // Repairing the installed release.
  assert.doesNotThrow(() => assertInstallable(next, { installed: '1.4.0', allowSame: true }))
  assert.throws(() => assertInstallable(next, { installed: '1.4.1', allowSame: true }), refused('older-version'))
  assert.throws(() => assertInstallable(next, { installed: 'dev' }), refused('older-version'))
})

test('a release that needs a stop in between is refused', () => {
  const next = release({ minimumFrom: '1.2.0' })
  assert.throws(() => assertInstallable(next, { installed: '1.1.0' }), refused('too-old-to-update'))
})

test('listed files must be there, unchanged and real files', t => {
  const dir = releaseFolder(t)
  assert.doesNotThrow(() => checkFiles(dir, release()))

  writeFileSync(path.join(dir, 'compose.yml'), 'changed')
  assert.throws(() => checkFiles(dir, release()), refused('changed-file'))

  rmSync(path.join(dir, 'compose.yml'))
  assert.throws(() => checkFiles(dir, release()), refused('changed-file'))

  const elsewhere = path.join(folder(t), 'compose.yml')
  writeFileSync(elsewhere, 'compose.yml')
  symlinkSync(elsewhere, path.join(dir, 'compose.yml'))
  assert.throws(() => checkFiles(dir, release()), refused('changed-file'))
})

test('a folder in the path may not be a link', t => {
  const dir = releaseFolder(t)
  const other = releaseFolder(t)
  rmSync(path.join(dir, 'router'), { recursive: true })
  symlinkSync(path.join(other, 'router'), path.join(dir, 'router'))
  assert.throws(() => checkFiles(dir, release()), refused('changed-file'))
})

test('version comparisons refuse coercion and unsafe numeric components', () => {
  for (const version of [['1.4.0'], '9007199254740993.1.2', '1.4.0\n']) {
    assert.throws(() => parse({ version, tag: 'v' + version }), refused('bad-release'))
  }
})
