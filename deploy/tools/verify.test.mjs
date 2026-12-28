// The signature flags are checked here; deploy/ci/signature.mjs proves them with the real cosign.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { release, releaseFolder } from './fixtures.mjs'
import { verifyRelease } from './verify.mjs'

const refused = code => error => error.code === code
const accepts = calls => (file, args, options) => {
  calls?.push({ file, args, options, blob: readFileSync(args.at(-1), 'utf8') })
  return { status: 0, stderr: '' }
}
const flags = args => Object.fromEntries(args.slice(1, -1).flatMap((value, i, all) => i % 2 ? [] : [[value, all[i + 1]]]))

test('the signature is bound to this repository, release.yml and the asked tag', t => {
  const dir = releaseFolder(t)
  const calls = []
  assert.equal(verifyRelease({ dir, tag: 'v1.4.0', run: accepts(calls) }).version, '1.4.0')

  assert.equal(calls.length, 1)
  const [{ file, args, options, blob }] = calls
  assert.equal(file, 'cosign')
  assert.equal(args[0], 'verify-blob')
  assert.deepEqual(flags(args), {
    '--bundle': path.join(dir, 'release.json.sigstore.json'),
    '--certificate-identity':
      'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/.github/workflows/release.yml@refs/tags/v1.4.0',
    '--certificate-oidc-issuer': 'https://token.actions.githubusercontent.com',
    '--certificate-github-workflow-repository': 'SenoirProject-MUICT/SecurityScanner-PolicyClient',
    '--certificate-github-workflow-ref': 'refs/tags/v1.4.0',
    '--certificate-github-workflow-trigger': 'release',
  })
  assert.equal(blob, readFileSync(path.join(dir, 'release.json'), 'utf8'))
  assert.equal(options.shell, undefined)
  assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'PATH'])
})

test('nothing is accepted when cosign says no or cannot run', t => {
  const dir = releaseFolder(t)
  for (const result of [{ status: 1, stderr: 'no matching signatures' }, { status: null, error: new Error('ENOENT') }]) {
    assert.throws(() => verifyRelease({ dir, tag: 'v1.4.0', run: () => result }), refused('signature'))
  }
})

test('what was signed is what is read, even if the file changes afterwards', t => {
  const dir = releaseFolder(t)
  const swap = () => {
    writeFileSync(path.join(dir, 'release.json'), JSON.stringify(release({ commit: 'b'.repeat(40) })))
    return { status: 0, stderr: '' }
  }
  assert.equal(verifyRelease({ dir, tag: 'v1.4.0', run: swap }).commit, 'a'.repeat(40))
})

test('a release for another tag is refused', t => {
  const dir = releaseFolder(t)
  assert.throws(() => verifyRelease({ dir, tag: 'v1.5.0', run: accepts() }), refused('wrong-tag'))
})

test('a tag that is not a release tag never reaches cosign', t => {
  const dir = releaseFolder(t)
  for (const tag of ['1.4.0', 'v1.4', 'v1.4.0\n', 'v1.4.0 --key=x', '', undefined]) {
    assert.throws(() => verifyRelease({ dir, tag, run: () => assert.fail('ran') }), refused('wrong-tag'), String(tag))
  }
})

test('changed files and older versions are refused', t => {
  const dir = releaseFolder(t)
  assert.throws(() => verifyRelease({ dir, tag: 'v1.4.0', installed: '2.0.0', run: accepts() }), refused('older-version'))
  writeFileSync(path.join(dir, 'database/roles.sql'), 'changed')
  assert.throws(() => verifyRelease({ dir, tag: 'v1.4.0', run: accepts() }), refused('changed-file'))
})

test('a missing signature is refused', t => {
  const dir = releaseFolder(t)
  writeFileSync(path.join(dir, 'release.json.sigstore.json'), '')
  assert.throws(() => verifyRelease({ dir, tag: 'v1.4.0', run: () => assert.fail('ran') }), refused('signature'))
})

for (const wrong of ['example/other', 'other.yml', 'v1.4.1']) {
  test('refuses a certificate from ' + wrong, t => {
    const identity = 'https://github.com/' + (wrong.includes('/') ? wrong : 'SenoirProject-MUICT/SecurityScanner-PolicyClient')
      + '/.github/workflows/' + (wrong.endsWith('.yml') ? wrong : 'release.yml')
      + '@refs/tags/' + (wrong.startsWith('v') ? wrong : 'v1.4.0')
    const run = (_, args) => ({ status: flags(args)['--certificate-identity'] === identity ? 0 : 1 })
    assert.throws(() => verifyRelease({ dir: releaseFolder(t), tag: 'v1.4.0', run }), refused('signature'))
  })
}
