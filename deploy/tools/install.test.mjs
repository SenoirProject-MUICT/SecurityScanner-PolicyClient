import test from 'node:test'
import assert from 'node:assert/strict'
import { questions } from './questions.mjs'
import { recovery } from './recovery.mjs'

const ip = '192.168.1.20'
async function interview(args, answers = [], lookup = async () => [ip]) {
  let output = ''
  const choice = await questions({ args, ip, addresses: [ip], lookup,
    print: value => { output += value },
    ask: async prompt => {
      output += prompt
      assert.ok(answers.length, 'Unexpected question: ' + prompt)
      return answers.shift()
    } })
  return { choice, output }
}

test('default private IP and own certificate', async () => {
  const { choice, output } = await interview([], ['localhost', 'my server', '', '', ''])
  assert.deepEqual(choice, { address: ip, connection: 'own' })
  for (const text of ['localhost', "isn\'t a full address", 'cloud server', 'Ready to install', 'https://' + ip]) {
    assert.ok(output.includes(text), text)
  }
})
test('HTTP requires separate consent even with yes', async () => {
  const args = ['--yes', '--address', ip, '--https', 'off']
  await assert.rejects(interview(args), /accept-no-encryption/)
  assert.equal((await interview([...args, '--accept-no-encryption'])).choice.connection, 'http')
  const { choice, output } = await interview([], ['', '2', '', '2', 'yes', ''])
  assert.equal(choice.connection, 'http')
  assert.match(output, /API keys are refused/)
})
test('public addresses never offer HTTP', async () => {
  const { output } = await interview([], ['203.0.113.7', 'y', ''])
  assert.doesNotMatch(output, /Not encrypted/)
  await assert.rejects(interview(['--yes', '--address', '203.0.113.7', '--https', 'off', '--accept-no-encryption']))
})
test('domain checks DNS again and normalizes the address', async () => {
  let count = 0
  const { choice } = await interview([], ['https://Zentra.company.com/', '1', '1', ''], async () => [count++ ? ip : '203.0.113.7'])
  assert.deepEqual(choice, { address: 'zentra.company.com', connection: 'auto' })
})
test('never silently replace keys or change version', () => {
  assert.throws(() => recovery(null, '1.0.0', true, false), /keys are missing/)
  assert.throws(() => recovery({ installed: '1.0.0' }, '2.0.0', true, true), /update/)
  assert.equal(recovery({ installing: '1.0.0' }, '1.0.0', true, true), 'resume')
  assert.equal(recovery({ installed: '1.0.0' }, '1.0.0', true, true), 'repair')
})

test('do not overwrite an unrelated command', async () => {
  const { ownsCommand } = await import('./recovery.mjs')
  assert.equal(ownsCommand('#!/bin/sh\necho mine'), false)
  assert.equal(ownsCommand('#!/bin/sh\n# Zentra server command\nset -eu'), true)
})
test('domain can fall back to IP and unsupported choices fail closed', async () => {
  const { choice, output } = await interview([], ['zentra.company.com', '1', '3', '', ''], async () => [])
  assert.equal(choice.connection, 'own')
  assert.match(output, /Automatic \(recommended\)/)
  await assert.rejects(interview(['--yes', '--address', 'zentra.company.com', '--https', 'off']))
  await assert.rejects(interview(['--yes', '--address', ip, '--https', 'proxy']))
})

test('only public bind mounts are readable to non-root containers', async t => {
  const { folder } = await import('./fixtures.mjs')
  const { writeAsset } = await import('./recovery.mjs')
  const { statSync } = await import('node:fs')
  const dir = folder(t)
  for (const name of ['database/roles.sql', 'database/pg_hba.conf', 'router/Caddyfile', 'release.json', 'compose.yml']) {
    writeAsset(dir, name, Buffer.from('example'))
    assert.equal(statSync(dir + '/' + name).mode & 0o777, name.includes('/') ? 0o644 : 0o600)
  }
})

const domain = 'zentra.company.com'
const elsewhere = async () => ['203.0.113.7']

test('a domain that points elsewhere (behind NAT) can be used on purpose', async () => {
  const { choice, output } = await interview([], [domain, '1', '4', ''], elsewhere)
  assert.deepEqual(choice, { address: domain, connection: 'auto' })
  for (const text of ['points to 203.0.113.7', 'This server has the address ' + ip,
    'Check again', 'Other address', 'IP address for now', 'anyway']) assert.ok(output.includes(text), text)
  const args = ['--yes', '--address', domain]
  await assert.rejects(interview(args, [], elsewhere), /203\.0\.113\.7.*192\.168\.1\.20.*--accept-other-address/s)
  assert.equal((await interview([...args, '--accept-other-address'], [], elsewhere)).choice.address, domain)
})
test('a domain that does not resolve is always refused', async () => {
  const none = async () => []
  await assert.rejects(interview(['--yes', '--address', domain, '--accept-other-address'], [], none), /could not find/)
  const { choice, output } = await interview([], [domain, '1', '4', '3', '', ''], none)
  assert.equal(choice.address, ip)
  assert.doesNotMatch(output, /anyway/)
})
test('an unfinished install asks again with the earlier answers as defaults', async () => {
  const previous = { address: '192.168.1.99', connection: 'http' }
  const again = async (args, answers = [], lookup) => {
    let output = ''
    const choice = await questions({ args, ip, addresses: [ip], lookup, previous, print: value => { output += value },
      ask: async prompt => { output += prompt; assert.ok(answers.length, prompt); return answers.shift() } })
    return { choice, output }
  }
  const kept = await again([], ['', '', 'yes', ''])
  assert.deepEqual(kept.choice, previous)
  assert.match(kept.output, /keep 192\.168\.1\.99/)
  assert.match(kept.output, /Choose 1 or 2 \[2\]/)
  assert.deepEqual((await again(['--yes'])).choice, previous)
  assert.deepEqual((await again(['--yes', '--address', ip])).choice, { address: ip, connection: 'own' })
  assert.deepEqual((await again(['--yes', '--https', 'own'])).choice, { address: previous.address, connection: 'own' })
  assert.deepEqual((await again([], [ip, '1', ''])).choice, { address: ip, connection: 'own' })
})
test('a finished install never ignores address options silently', async () => {
  const { changesAddress } = await import('./recovery.mjs')
  for (const args of [['--address', ip], ['--https=off'], ['--yes', '--accept-no-encryption'], ['--accept-other-address']]) {
    assert.equal(changesAddress(args), true, args.join(' '))
  }
  assert.equal(changesAddress(['--yes']), false)
})
test('a failed install says the command can be run again', async () => {
  const { failureText } = await import('./recovery.mjs')
  const error = { code: 'compose-failed', message: 'Zentra could not start the database.' }
  assert.match(failureText(error, 'install'), /^Zentra could not start the database\.\nThen run the same command again\./)
  assert.equal(failureText(error, 'command'), error.message)
})
test('the installer explains the options for the current OS without changing anything', async () => {
  const { spawnSync } = await import('node:child_process')
  const result = spawnSync('sh', [new URL('../install.sh', import.meta.url).pathname, '--help'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const options = process.platform === 'darwin'
    ? ['--port', 'Docker Desktop', 'OrbStack']
    : ['--address', '--https', '--yes', '--accept-no-encryption', '--accept-other-address']
  for (const option of options) {
    assert.ok(result.stdout.includes(option), option)
  }
})
test('Ctrl+C reaches the tools: Node is never the first process', async () => {
  const { readFileSync } = await import('node:fs')
  for (const name of ['../install.sh', '../zentra']) {
    assert.match(readFileSync(new URL(name, import.meta.url), 'utf8'), /docker run --rm --init -i /, name)
  }
})
