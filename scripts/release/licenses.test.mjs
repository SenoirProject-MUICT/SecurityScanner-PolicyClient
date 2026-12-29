import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { digestReference, pinnedImages } from './compose-images.mjs'
import { copiedSources, verifyLicenses } from './licenses.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const cli = fileURLToPath(new URL('./licenses.mjs', import.meta.url))

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-licenses-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(path.join(ROOT, 'deploy'), path.join(dir, 'deploy'), { recursive: true })
  return dir
}
const messages = (result) => result.errors.join('\n')

test('pinnedImages reads the pinned service images and ignores our own build references', () => {
  const images = pinnedImages(readFileSync(path.join(ROOT, 'deploy/compose.yml'), 'utf8'))
  assert.deepEqual(images.map((image) => image.service), ['db', 'auth', 'storage', 'rest', 'router'])
  assert.ok(images.every((image) => /@sha256:[0-9a-f]{64}$/.test(image.ref)))
  assert.equal(images.find((image) => image.service === 'db').tag, '17.12.0.006')
})

test('digestReference drops the tag so Skopeo accepts the source reference', () => {
  const digest = 'a'.repeat(64)
  assert.equal(digestReference(`public.ecr.aws/supabase/postgres:17.12.0.006@sha256:${digest}`), `public.ecr.aws/supabase/postgres@sha256:${digest}`)
  assert.equal(digestReference(`docker.io/library/caddy:2.10.2-alpine@sha256:${digest}`), `docker.io/library/caddy@sha256:${digest}`)
  assert.equal(digestReference(`registry.example:5000/team/app:1.2@sha256:${digest}`), `registry.example:5000/team/app@sha256:${digest}`)
  assert.throws(() => digestReference('docker.io/library/caddy:2.10.2'), /digest/i)
})

test('copiedSources lists the five pinned image sources without tags', () => {
  const sources = copiedSources({ root: ROOT })
  assert.equal(sources.length, 5)
  for (const line of sources) {
    const [image, reference, ...rest] = line.split(' ')
    assert.ok(image && reference && rest.length === 0, line)
    assert.match(reference, /^[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$/, line)
    assert.ok(!reference.slice(0, reference.indexOf('@')).includes(':'), line)
  }
  assert.ok(sources.some((line) => line.startsWith('db public.ecr.aws/supabase/postgres@sha256:')))
  assert.ok(sources.some((line) => line.startsWith('caddy docker.io/library/caddy@sha256:')))
})

test('the checked-in licences and notices are complete', () => {
  const result = verifyLicenses({ root: ROOT })
  assert.equal(result.ok, true, messages(result))
  assert.deepEqual(result.errors, [])
})

test('every copied image has a non-empty licence, a pinned reference and a notice line', (t) => {
  const missing = fixture(t)
  rmSync(path.join(missing, 'deploy/licenses/postgres.txt'))
  assert.match(messages(verifyLicenses({ root: missing })), /postgres\.txt.*missing|missing.*postgres\.txt/i)

  const empty = fixture(t)
  writeFileSync(path.join(empty, 'deploy/licenses/gotrue.txt'), '  \n')
  assert.match(messages(verifyLicenses({ root: empty })), /gotrue\.txt.*empty|empty.*gotrue\.txt/i)

  const unlisted = fixture(t)
  writeFileSync(path.join(unlisted, 'deploy/licenses/redis.txt'), 'MIT\n')
  assert.match(messages(verifyLicenses({ root: unlisted })), /redis\.txt.*not.*manifest|manifest.*redis\.txt/i)

  const misplaced = fixture(t)
  const compose = readFileSync(path.join(misplaced, 'deploy/compose.yml'), 'utf8')
  writeFileSync(path.join(misplaced, 'deploy/compose.yml'), compose.replace('postgres:17.12.0.006@', 'postgres:17.12.0.007@'))
  assert.match(messages(verifyLicenses({ root: misplaced })), /db.*pinned|pinned.*db/i)

  const extra = fixture(t)
  const composeText = readFileSync(path.join(extra, 'deploy/compose.yml'), 'utf8')
  const service = `  cache:\n    image: docker.io/library/redis:7@sha256:${'a'.repeat(64)}\n`
  writeFileSync(path.join(extra, 'deploy/compose.yml'), composeText.replace('\nvolumes:\n', `\n${service}\nvolumes:\n`))
  assert.match(messages(verifyLicenses({ root: extra })), /cache/)
})

test('licence files copied by our Dockerfiles stay copied, and the notice lists them all', (t) => {
  const uncopied = fixture(t)
  const dockerfile = path.join(uncopied, 'deploy/web/Dockerfile')
  writeFileSync(dockerfile, readFileSync(dockerfile, 'utf8').replace('deploy/licenses/caddy.txt deploy/licenses/caddy-docker.txt', 'deploy/licenses/caddy-docker.txt'))
  assert.match(messages(verifyLicenses({ root: uncopied })), /caddy\.txt.*Dockerfile|Dockerfile.*caddy\.txt/i)

  const notice = fixture(t)
  const noticeFile = path.join(notice, 'deploy/licenses/NOTICE.txt')
  writeFileSync(noticeFile, readFileSync(noticeFile, 'utf8').replaceAll('postgrest.txt', 'other.txt'))
  assert.match(messages(verifyLicenses({ root: notice })), /postgrest\.txt.*NOTICE|NOTICE.*postgrest\.txt/i)

  const broken = fixture(t)
  appendFileSync(path.join(broken, 'deploy/licenses/manifest.json'), ' ')
  writeFileSync(path.join(broken, 'deploy/licenses/manifest.json'), '{')
  assert.match(messages(verifyLicenses({ root: broken })), /manifest/i)
})

test('the licence command exits 0 on this repository and 1 on a broken copy', (t) => {
  const good = spawnSync(process.execPath, [cli, '--root', ROOT], { encoding: 'utf8' })
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /OK/i)

  const sources = spawnSync(process.execPath, [cli, '--root', ROOT, '--copied-sources'], { encoding: 'utf8' })
  assert.equal(sources.status, 0, sources.stderr)
  assert.deepEqual(sources.stdout.trim().split('\n'), copiedSources({ root: ROOT }))
  assert.doesNotMatch(sources.stdout, /:[^:@/\s]+@sha256:/)

  const dir = fixture(t)
  rmSync(path.join(dir, 'deploy/licenses/storage.txt'))
  const bad = spawnSync(process.execPath, [cli, '--root', dir], { encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /storage\.txt/)
})
