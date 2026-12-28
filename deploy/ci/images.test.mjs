import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { cacheKey, overrideYaml, pinnedImages, restoreKeys } from './images.mjs'

const compose = readFileSync(new URL('../compose.yml', import.meta.url), 'utf8')
const services = ['db', 'auth', 'storage', 'rest', 'router']

test('reads the pinned server images from the compose file, and only those', () => {
  const images = pinnedImages(compose)
  assert.deepEqual(images.map((image) => image.service), services)
  for (const image of images) {
    assert.match(image.ref, /^[\w./-]+:[\w.-]+@sha256:[a-f0-9]{64}$/, image.service)
    assert.equal(image.image, image.ref.replace(/@sha256:.*$/, ''), image.service)
  }
})

test('the cache key is built from the pinned references only', () => {
  const images = pinnedImages(compose)
  const key = cacheKey(images)
  assert.match(key, /^server-images-v1-[a-f0-9]{64}$/)
  assert.equal(key, cacheKey(images))
  // An unrelated edit to the compose file keeps the key.
  assert.equal(cacheKey(pinnedImages(compose.replace('mem_limit: 700m', 'mem_limit: 800m'))), key)
  // A changed digest, or a changed version, makes a new key.
  for (const image of images) {
    const changed = compose.replace(image.ref, image.ref.replace(/[a-f0-9]{64}$/, '0'.repeat(64)))
    assert.notEqual(cacheKey(pinnedImages(changed)), key, image.service)
  }
  // The version prefix's own restore key cannot bring an older version's copy back; the
  // unversioned one only matches a copy saved before the prefix was added.
  assert.deepEqual(restoreKeys(images), [
    'server-images-v1-',
    `server-images-${key.slice('server-images-v1-'.length)}`,
  ])
})

test('the override points the pinned services at the loaded images only', () => {
  const images = pinnedImages(compose)
  const override = parse(overrideYaml(images), { merge: true })
  assert.deepEqual(Object.keys(override.services), services)
  for (const image of images) {
    assert.equal(override.services[image.service].image, image.image)
    assert.deepEqual(Object.keys(override.services[image.service]), ['image'])
  }
})

test('the command line prints the list, the key and writes the override', () => {
  const script = fileURLToPath(new URL('images.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
  const images = pinnedImages(compose)
  assert.deepEqual(run('list').stdout.trim().split('\n'), images.map((image) => image.ref))
  assert.equal(run('key').stdout.trim(), cacheKey(images))
  assert.deepEqual(run('restore-keys').stdout.trim().split('\n'), restoreKeys(images))
  const file = fileURLToPath(new URL('override.images.yml', import.meta.url))
  try {
    const result = run('override', file)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(file, 'utf8'), overrideYaml(images))
  } finally {
    spawnSync('rm', ['-f', file])
  }
})
