import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { checkFormat, fail, readFile, version } from './release.mjs'

export const API_IDS = Object.freeze({ uid: 10001, gid: 10001 })

export function writeAtomic(file, data, { mode = 0o600, keep = false, owner } = {}) {
  const dir = path.dirname(file)
  const temp = path.join(dir, '.' + randomUUID())
  const fd = fs.openSync(temp, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, data)
      if (owner) fs.fchownSync(fd, owner.uid, owner.gid)
      fs.fchmodSync(fd, mode)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    if (keep) {
      fs.linkSync(temp, file)
      fs.unlinkSync(temp)
    } else fs.renameSync(temp, file)
    const parent = fs.openSync(dir, 'r')
    try { fs.fsyncSync(parent) } finally { fs.closeSync(parent) }
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

export function prepareDirectory(dir, mode, owner) {
  fs.mkdirSync(dir, { recursive: true, mode })
  if (!fs.lstatSync(dir).isDirectory()) fail('bad-directory')
  if (owner) fs.chownSync(dir, owner.uid, owner.gid)
  fs.chmodSync(dir, mode)
}

export function prepareUpdateDir(dir, owner = API_IDS) {
  prepareDirectory(dir, 0o750, owner)
}

export function writeStatus(dir, status, owner = API_IDS) {
  writeAtomic(path.join(dir, 'status.json'), JSON.stringify(status), { mode: 0o640, owner })
}

function readJson(file, code) {
  const bytes = readFile(file, 16384, code)
  if (!bytes) return null
  try {
    const data = JSON.parse(bytes)
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch { /* Never include source text in errors. */ }
  fail(code)
}

export function readRequest(dir) {
  const request = readJson(path.join(dir, 'request.json'), 'bad-request')
  if (!request) return null
  const { version: tag, token } = request
  if (typeof tag !== 'string' || !tag.startsWith('v') || !version(tag.slice(1))
    || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail('bad-request')
  return { version: tag, token }
}

function checked(state) {
  checkFormat(state.format, 'bad-state')
  if (Object.keys(state).length !== 3 || ![state.installed, state.installing].every(
    value => value === null || version(value))) fail('bad-state')
  return state
}

export function readState(dir) {
  const state = readJson(path.join(dir, 'state.json'), 'bad-state')
  return state && checked(state)
}

export function writeState(dir, state) {
  readState(dir)
  writeAtomic(path.join(dir, 'state.json'), JSON.stringify(checked({ format: 1, ...state })))
}

// flock on inherited fd 3 holds the lock on our open file description even after
// the utility exits. Never unlink the inode. The kernel closes it on process death.
export function withLock(file, work, run = spawnSync) {
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600)
  let asyncWork = false
  try {
    const result = run('flock', ['-n', '3'], {
      env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'ignore', 'ignore', fd],
    })
    if (result.status === 1) fail('busy', 'Zentra is already running a server task.')
    if (result.status !== 0 || result.error) fail('no-lock')
    const value = work()
    if (typeof value?.then === 'function') {
      asyncWork = true
      return Promise.resolve(value).finally(() => fs.closeSync(fd))
    }
    return value
  } finally {
    if (!asyncWork) fs.closeSync(fd)
  }
}
