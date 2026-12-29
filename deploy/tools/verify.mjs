import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { assertInstallable, checkFiles, fail, parseRelease, readFile, version } from './release.mjs'

const repository = 'SenoirProject-MUICT/SecurityScanner-PolicyClient'
export const cleanEnv = { HOME: '/root', PATH: '/usr/local/bin:/usr/bin:/bin' }
const verified = new WeakSet()
export const isVerified = release => verified.has(release)

export function verifyRelease({ dir, tag, installed, allowSame, run = spawnSync, env = cleanEnv }) {
  if (typeof tag !== 'string' || !tag.startsWith('v') || !version(tag.slice(1))) fail('wrong-tag')
  if (!path.isAbsolute(dir) || !fs.lstatSync(dir).isDirectory()) fail('signature')
  const bytes = readFile(path.join(dir, 'release.json'), 4 << 20, 'signature')
  const bundle = path.join(dir, 'release.json.sigstore.json')
  if (!bytes?.length || !readFile(bundle, 1 << 20, 'signature')?.length) fail('signature')
  const temp = fs.mkdtempSync('/tmp/zentra-check-')
  try {
    const blob = path.join(temp, 'release.json')
    fs.writeFileSync(blob, bytes, { mode: 0o600 })
    const ref = 'refs/tags/' + tag
    const result = run('cosign', ['verify-blob', '--bundle', bundle,
      '--certificate-identity', `https://github.com/${repository}/.github/workflows/release.yml@${ref}`,
      '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com',
      '--certificate-github-workflow-repository', repository,
      '--certificate-github-workflow-ref', ref,
      '--certificate-github-workflow-trigger', 'release', blob],
    { env, stdio: 'ignore', timeout: 120000 })
    if (result.status !== 0 || result.error) fail('signature')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
  const release = parseRelease(bytes)
  if (release.tag !== tag) fail('wrong-tag')
  assertInstallable(release, { installed, allowSame })
  checkFiles(dir, release)
  verified.add(release)
  return release
}
