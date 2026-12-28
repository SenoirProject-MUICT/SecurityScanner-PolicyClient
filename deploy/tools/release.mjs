import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export function fail(code, message = code) {
  throw Object.assign(new Error(message), { code })
}

export function checkFormat(format, code) {
  if (Number.isInteger(format) && format > 1) fail('newer-format', 'This file needs a newer Zentra.')
  if (format !== 1) fail(code)
}

export function version(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}$/.test(value)
}

function compare(a, b) {
  const right = b.split('.')
  return a.split('.').map((n, i) => Number(n) - Number(right[i])).find(Boolean) ?? 0
}

const files = ['compose.yml', 'compose.ports.yml', 'compose.proxy.yml', 'database/roles.sql',
  'database/pg_hba.conf', 'router/Caddyfile']
const images = ['web', 'api', 'migrate', 'tools', 'db', 'auth', 'rest', 'storage', 'caddy']
const fields = ['format', 'version', 'tag', 'commit', 'minimumFrom', 'postgres', 'images', 'files', 'migrations']
const exact = (obj, names) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj, name))
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
const digest = value => matches(value, /^[a-f0-9]{64}$/)

export function parseRelease(text) {
  let r
  try { r = JSON.parse(text) } catch { fail('bad-release') }
  checkFormat(r?.format, 'bad-release')
  if (!exact(r, fields) || !version(r.version) || r.tag !== 'v' + r.version
    || !version(r.minimumFrom) || compare(r.minimumFrom, r.version) > 0
    || !matches(r.commit, /^[a-f0-9]{40}$/) || !matches(r.postgres, /^\d+(?:\.\d+){3}$/)
    || !exact(r.images, images) || !images.every(key => matches(r.images[key],
      /^ghcr\.io\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+@sha256:[a-f0-9]{64}$/))
    || !exact(r.files, files) || !files.every(name => digest(r.files[name]))
    || !r.migrations || typeof r.migrations !== 'object' || Array.isArray(r.migrations)
    || !Object.keys(r.migrations).length || !Object.entries(r.migrations).every(([name, hash]) =>
      /^\d{14}_[a-zA-Z0-9_-]+\.sql$/.test(name) && digest(hash))) fail('bad-release')
  for (const obj of [r.images, r.files, r.migrations]) Object.freeze(obj)
  return Object.freeze(r)
}

export function assertInstallable(next, { installed, allowSame } = {}) {
  if (installed == null) return
  if (!version(installed) || compare(next.version, installed) < (allowSame === true ? 0 : 1)) fail('older-version')
  if (compare(installed, next.minimumFrom) < 0) fail('too-old-to-update')
}

// O_NONBLOCK also keeps a FIFO in the API-writable directory from hanging the helper.
export function readFile(file, limit, code, { privateFile = false } = {}) {
  let fd
  try {
    const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants
    fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) fail(code)
    if (privateFile && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || stat.nlink !== 1)) fail(code)
    const buffer = Buffer.alloc(stat.size + 1)
    if (fs.readSync(fd, buffer) !== stat.size) fail(code)
    return buffer.subarray(0, stat.size)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    fail(code)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

export function checkFiles(dir, release) {
  for (const name of files) {
    const file = path.join(dir, name)
    if (!fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isDirectory()) fail('changed-file')
    const bytes = readFile(file, 4 << 20, 'changed-file')
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== release.files[name]) fail('changed-file')
  }
}
