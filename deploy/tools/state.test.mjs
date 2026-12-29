import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder, me } from './fixtures.mjs'
import { API_IDS, prepareUpdateDir, readRequest, readState, withLock, writeAtomic, writeState, writeStatus } from './state.mjs'

const refused = code => error => error.code === code
const mode = file => fs.statSync(file).mode & 0o777

test('a file is written whole, with the asked rights, and leaves nothing behind', t => {
  const dir = folder(t)
  const file = path.join(dir, 'a')
  writeAtomic(file, 'one', { mode: 0o600 })
  writeAtomic(file, 'two', { mode: 0o640 })
  assert.equal(fs.readFileSync(file, 'utf8'), 'two')
  assert.equal(mode(file), 0o640)
  assert.deepEqual(fs.readdirSync(dir), ['a'])
})

test('a new file never takes the place of an existing one', t => {
  const file = path.join(folder(t), 'a')
  writeAtomic(file, 'first', { mode: 0o600, keep: true })
  assert.throws(() => writeAtomic(file, 'second', { mode: 0o600, keep: true }), { code: 'EEXIST' })
  assert.equal(fs.readFileSync(file, 'utf8'), 'first')
})

for (const step of ['writeFileSync', 'fsyncSync', 'renameSync']) {
  test(`a full disk at ${step} leaves the old file usable`, t => {
    const dir = folder(t)
    const file = path.join(dir, 'a')
    writeAtomic(file, 'old', { mode: 0o600 })
    t.mock.method(fs, step, () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
    assert.throws(() => writeAtomic(file, 'new', { mode: 0o600 }), { code: 'ENOSPC' })
    t.mock.restoreAll()
    assert.equal(fs.readFileSync(file, 'utf8'), 'old')
    assert.deepEqual(fs.readdirSync(dir), ['a'])
  })
}

test('the state is read back, and a missing one is not invented', t => {
  const dir = folder(t)
  assert.equal(readState(dir), null)
  writeState(dir, { installed: null, installing: '1.4.0' })
  assert.deepEqual(readState(dir), { format: 1, installed: null, installing: '1.4.0' })
  assert.equal(mode(path.join(dir, 'state.json')), 0o600)
})

test('an unknown newer or damaged state is refused, never guessed', t => {
  const dir = folder(t)
  const file = path.join(dir, 'state.json')
  fs.writeFileSync(file, '{"format":2,"installed":"9.0.0"}')
  assert.throws(() => readState(dir), refused('newer-format'))
  assert.throws(() => writeState(dir, { installed: '1.0.0', installing: null }), refused('newer-format'))
  for (const text of ['', '{', '[]', '{"format":1,"installed":"latest","installing":null}', '{"installed":null}']) {
    fs.writeFileSync(file, text)
    assert.throws(() => readState(dir), refused('bad-state'), text)
  }
})

test('the update folder and status belong to the API user and group 10001', t => {
  assert.deepEqual(API_IDS, { uid: 10001, gid: 10001 })
  const dir = path.join(folder(t), 'update')
  prepareUpdateDir(dir, me)
  assert.equal(mode(dir), 0o750)
  assert.equal(fs.statSync(dir).gid, me.gid)
  fs.chmodSync(dir, 0o700)
  prepareUpdateDir(dir, me)
  assert.equal(mode(dir), 0o750)

  writeStatus(dir, { state: 'running', paused: true }, me)
  assert.equal(mode(path.join(dir, 'status.json')), 0o640)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')), { state: 'running', paused: true })
})

test('a link left in the update folder is replaced, not followed', t => {
  const dir = folder(t)
  const outside = path.join(folder(t), 'secret')
  fs.writeFileSync(outside, 'keep')
  fs.symlinkSync(outside, path.join(dir, 'status.json'))
  writeStatus(dir, { state: 'running' }, me)
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep')
  assert.ok(fs.lstatSync(path.join(dir, 'status.json')).isFile())
})

test('a request from the app is read only when it is a private regular file with a version and token', t => {
  const dir = folder(t)
  const file = path.join(dir, 'request.json')
  const token = 'A'.repeat(43)
  assert.equal(readRequest(dir), null)
  fs.writeFileSync(file, JSON.stringify({ version: 'v1.5.0', token, extra: 'ignored' }), { mode: 0o600 })
  assert.deepEqual(readRequest(dir), { version: 'v1.5.0', token })
  assert.deepEqual(readRequest(dir, { expectedUid: process.getuid() }), { version: 'v1.5.0', token })
  assert.throws(() => readRequest(dir, { expectedUid: process.getuid() + 1 }), refused('bad-request'))
  for (const mode of [0o644, 0o640, 0o666]) {
    fs.chmodSync(file, mode)
    assert.throws(() => readRequest(dir), refused('bad-request'), mode.toString(8))
  }
  fs.chmodSync(file, 0o600)
  for (const bad of ['{', '[]', JSON.stringify({ version: '1.5.0', token }), JSON.stringify({ version: 'v1.5.0;x', token }),
    JSON.stringify({ version: '../v1.5.0', token }), JSON.stringify({ version: 'v01.5.0', token }),
    JSON.stringify({ version: 'v1.5.0', token: 'a b' }), 'x'.repeat(100_000)]) {
    fs.writeFileSync(file, bad, { mode: 0o600 })
    assert.throws(() => readRequest(dir), refused('bad-request'), bad.slice(0, 60))
  }
  fs.rmSync(file)
  const linked = path.join(folder(t), 'other.json')
  fs.writeFileSync(linked, JSON.stringify({ version: 'v1.5.0', token }), { mode: 0o600 })
  fs.linkSync(linked, file)
  assert.throws(() => readRequest(dir), refused('bad-request'))
  fs.rmSync(file)
  fs.symlinkSync('/etc/hosts', file)
  assert.throws(() => readRequest(dir), refused('bad-request'))
  fs.rmSync(file)
  // A pipe would make a plain read wait for ever.
  assert.equal(spawnSync('mkfifo', [file]).status, 0)
  assert.throws(() => readRequest(dir), refused('bad-request'))
})

// The kernel lock needs the flock command: Linux has it (CI and the tools image), macOS does not.
const noFlock = spawnSync('flock', ['--version']).error ? 'no flock command on this computer' : false

test('only one run at a time, and a killed run does not block the next', { skip: noFlock }, async t => {
  const lock = path.join(folder(t), 'lock')
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withLock } from ${JSON.stringify(new URL('./state.mjs', import.meta.url).href)}
    withLock(${JSON.stringify(lock)}, () => { process.stdout.write('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000) })
  `], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => holder.kill('SIGKILL'))
  await once(holder.stdout, 'data')
  assert.throws(() => withLock(lock, () => assert.fail('ran')), refused('busy'))
  holder.kill('SIGKILL')
  await once(holder, 'exit')
  assert.equal(withLock(lock, () => 'ran'), 'ran')
})

test('a lock that cannot be taken stops the run', t => {
  const lock = path.join(folder(t), 'lock')
  const run = status => () => status
  assert.throws(() => withLock(lock, () => assert.fail('ran'), run({ status: 1 })), refused('busy'))
  assert.throws(() => withLock(lock, () => assert.fail('ran'), run({ status: null, error: new Error('ENOENT') })), refused('no-lock'))
  assert.equal(withLock(lock, () => 'ran', run({ status: 0 })), 'ran')
})
