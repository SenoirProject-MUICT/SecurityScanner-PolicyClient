// Shared by the tests in this folder. Not copied into the tools image.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export function folder(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const digest = text => createHash('sha256').update(text).digest('hex')
const files = ['compose.yml', 'compose.ports.yml', 'compose.proxy.yml', 'database/roles.sql',
  'database/pg_hba.conf', 'router/Caddyfile']
const images = ['web', 'api', 'migrate', 'tools', 'db', 'auth', 'rest', 'storage', 'caddy']

export function release(changes = {}) {
  return {
    format: 1,
    version: '1.4.0',
    tag: 'v1.4.0',
    commit: 'a'.repeat(40),
    minimumFrom: '1.0.0',
    postgres: '17.12.0.006',
    images: Object.fromEntries(images.map(name => [name, `ghcr.io/example/zentra-${name}@sha256:${digest(name)}`])),
    files: Object.fromEntries(files.map(name => [name, digest(name)])),
    migrations: { '20260101000000_first.sql': digest('first') },
    ...changes,
  }
}

// A release folder as a server has it: the listed files, release.json and its signature.
export function releaseFolder(t, content = release()) {
  const dir = folder(t)
  for (const name of files) {
    mkdirSync(path.join(dir, path.dirname(name)), { recursive: true })
    writeFileSync(path.join(dir, name), name)
  }
  writeFileSync(path.join(dir, 'release.json'), JSON.stringify(content))
  writeFileSync(path.join(dir, 'release.json.sigstore.json'), '{}')
  return dir
}

export const me = { uid: process.getuid(), gid: process.getgid() }
