import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/
const releaseRefs = ['refs/tags', 'refs/policydesk-update']

export function compareReleaseTags(a, b) {
  const [left, right] = [a, b].map((value) => RELEASE_TAG.exec(value)?.slice(1).map(Number) ?? [0, 0, 0])
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function readVersion(root, suppliedVersion) {
  const supplied = suppliedVersion?.trim().replace(/^v/, '')
  if (supplied) return { version: supplied, label: `v${supplied}` }

  const dev = { version: '0.0.0', label: 'dev' }
  // A source archive can sit inside another Git checkout. Use only this copy's refs.
  if (!existsSync(path.join(root, '.git'))) return dev
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return result.status === 0 ? result.stdout.trim() : ''
  }
  const highestTag = (...filters) => git('for-each-ref', '--format=%(refname:strip=2)', ...filters, ...releaseRefs)
    .split('\n').filter((ref) => RELEASE_TAG.test(ref)).sort(compareReleaseTags).at(-1)

  const exact = highestTag('--points-at=HEAD', '--merged=HEAD')
  if (exact) return { version: exact.slice(1), label: exact }

  const base = highestTag('--merged=HEAD')
  if (!base) return dev
  const commit = git('rev-parse', '--short=7', 'HEAD')
  return commit ? { version: base.slice(1), label: `dev (${commit}) · based on ${base}` } : dev
}
