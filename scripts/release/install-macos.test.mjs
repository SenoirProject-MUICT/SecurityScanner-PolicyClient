import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { renderInstallScript } from './install-script.mjs'

const tools = `ghcr.io/example/zentra/tools@sha256:${'a'.repeat(64)}`

function runInstaller(t, args, { project = 'zentratest', busy = false, context = 'unix:///var/run/docker.sock' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-mac-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dirWithoutSymlinks = spawnSync('sh', ['-c', 'cd "$1" && pwd -P', 'sh', dir], { encoding: 'utf8' }).stdout.trim()
  const install = path.join(dir, 'install.sh')
  const home = path.join(dirWithoutSymlinks, 'data')
  writeFileSync(install, renderInstallScript(readFileSync(new URL('../../deploy/install.sh', import.meta.url), 'utf8'), {
    version: '1.4.0', toolsImage: tools,
  }))
  const mock = (name, body) => writeFileSync(path.join(dir, name), '#!/bin/sh\n' + body, { mode: 0o755 })
  mock('uname', 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac')
  mock('id', 'echo 501')
  mock('df', "printf 'Header\\n/volume 10000000 0 10000000 0%% /\\n'")
  mock('lsof', busy ? 'exit 0' : 'exit 1')
  mock('docker', `printf '%s\\n' "$@" >> "$DOCKER_CALLS"
if [ "$1" = context ]; then
  echo "$MOCK_CONTEXT"
fi`)
  mock('sudo', 'exit 99')
  mock('systemctl', 'exit 99')
  mkdirSync(path.join(dir, 'profile'))
  const calls = path.join(dir, 'calls')
  writeFileSync(calls, '')
  const result = spawnSync('/bin/sh', [install, ...args], {
    encoding: 'utf8',
    env: { PATH: dir + ':/usr/bin:/bin', HOME: path.join(dir, 'profile'), ZENTRA_HOME: home,
      ZENTRA_PROJECT: project, DOCKER_CALLS: calls, MOCK_CONTEXT: context },
  })
  return { ...result, home, calls: readFileSync(calls, 'utf8').split('\n') }
}

test('Darwin hands the pinned tools image the isolated project, mount and selected port', { skip: process.platform === 'win32' }, t => {
  const result = runInstaller(t, ['--port', '18123'])
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.calls.includes(`${result.home}:${result.home}`))
  assert.ok(result.calls.includes('ZENTRA_PLATFORM=darwin'))
  assert.ok(result.calls.includes('ZENTRA_PROJECT=zentratest'))
  assert.deepEqual(result.calls.slice(-8), [tools, 'install.mjs', '1.4.0', tools, 'install', '--port', '18123', ''])
  assert.match(result.stdout, /bin\/zentra/)
})

test('Darwin refuses bad ports, occupied ports, remote contexts and invalid project names before launching tools',
  { skip: process.platform === 'win32' }, t => {
    for (const [args, options, error] of [
      [['--port', '80'], {}, /1024 to 65535/],
      [[], { busy: true }, /Port 8080 is in use/],
      [[], { context: 'ssh://remote' }, /local Docker context/],
      [[], { project: 'policies-client' }, /ZENTRA_PROJECT/],
    ]) {
      const result = runInstaller(t, args, options)
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, error)
      assert.ok(!result.calls.includes('run'))
    }
  })
