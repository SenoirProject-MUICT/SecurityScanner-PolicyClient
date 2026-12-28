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
  const { choice } = await interview([], ['https://Zentra.company.com/', '1', ''], async () => [count++ ? ip : '203.0.113.7'])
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
  const { choice, output } = await interview([], ['zentra.company.com', '3', '', ''], async () => [])
  assert.equal(choice.connection, 'own')
  assert.match(output, /Automatic \(recommended\)/)
  await assert.rejects(interview(['--yes', '--address', 'zentra.company.com', '--https', 'own']))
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
