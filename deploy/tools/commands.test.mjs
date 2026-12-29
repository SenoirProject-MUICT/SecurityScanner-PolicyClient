import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMMAND_HELP, isServerCommand, runServerCommand, validateCommandArgs } from './commands.mjs'
import { runCompose } from './compose.mjs'
import { ensureSecrets, readSecrets, writeSettings } from './config.mjs'
import { folder, releaseFolder } from './fixtures.mjs'
import { verifyRelease } from './verify.mjs'

test('help text lists all company server commands', () => {
  for (const name of ['reset-owner', 'reset-password', 'convert-pictures', 'mail-relay']) {
    assert.ok(COMMAND_HELP.includes(name), name)
    assert.equal(isServerCommand(name), true, name)
  }
  assert.equal(isServerCommand('status'), false)
  assert.equal(isServerCommand('backup'), false)
})

test('reset-owner accepts only no args or --password-stdin and refuses secrets in argv', () => {
  assert.deepEqual(validateCommandArgs('reset-owner', []), [])
  assert.deepEqual(validateCommandArgs('reset-owner', ['--password-stdin']), ['--password-stdin'])
  assert.throws(() => validateCommandArgs('reset-owner', ['--password', 'secret']), /help/i)
  assert.throws(() => validateCommandArgs('reset-owner', ['extra']), /help/i)
})

test('reset-password validates the email address and refuses passwords in argv', () => {
  assert.deepEqual(validateCommandArgs('reset-password', ['alice@company.example']), ['alice@company.example'])
  assert.deepEqual(
    validateCommandArgs('reset-password', ['alice@company.example', '--note', 'Lost phone']),
    ['alice@company.example', '--note', 'Lost phone'],
  )
  assert.throws(() => validateCommandArgs('reset-password', []), /email/i)
  assert.throws(() => validateCommandArgs('reset-password', ['not-an-email']), /email/i)
  assert.throws(() => validateCommandArgs('reset-password', ['--password', 'secret']), /email/i)
  assert.throws(() => validateCommandArgs('reset-password', ['a@b.co', '--password', 'secret']), /help/i)
  assert.throws(() => validateCommandArgs('reset-password', ['a@b.co\nline']), /email/i)
})

test('convert-pictures allowlists only supported flags', () => {
  assert.deepEqual(validateCommandArgs('convert-pictures', []), [])
  assert.deepEqual(validateCommandArgs('convert-pictures', ['--dry-run']), ['--dry-run'])
  assert.deepEqual(validateCommandArgs('convert-pictures', ['--convert']), ['--convert'])
  assert.deepEqual(
    validateCommandArgs('convert-pictures', ['--delete-originals', '--confirm-count', '12']),
    ['--delete-originals', '--confirm-count', '12'],
  )
  assert.throws(() => validateCommandArgs('convert-pictures', ['--delete-originals', '--confirm-count', 'abc']), /count/i)
  assert.throws(() => validateCommandArgs('convert-pictures', ['--rm-rf']), /help/i)
  assert.throws(() => validateCommandArgs('convert-pictures', ['--confirm-count', '3']), /delete-originals/i)
})

test('mail-relay allowlists status and safe set flags and refuses secrets in argv', () => {
  assert.deepEqual(validateCommandArgs('mail-relay', []), [])
  assert.deepEqual(validateCommandArgs('mail-relay', ['status']), ['status'])
  assert.deepEqual(
    validateCommandArgs('mail-relay', ['set', '--provider', 'other', '--host', 'mail.company.example', '--port', '587']),
    ['set', '--provider', 'other', '--host', 'mail.company.example', '--port', '587'],
  )
  assert.throws(() => validateCommandArgs('mail-relay', ['set', '--secret', 'hunter2']), /help/i)
  assert.throws(() => validateCommandArgs('mail-relay', ['set', '--password', 'hunter2']), /help/i)
  assert.throws(() => validateCommandArgs('mail-relay', ['unknown']), /help/i)
})

const OWNER_ID = '11111111-1111-1111-1111-111111111111'

test('runServerCommand for reset-owner reads owner, checks expected owner, and ends links for that exact owner', async () => {
  const calls = []
  const output = []
  const compose = (action, service, options) => {
    calls.push({ action, service, options })
    return action === 'readOwner' ? `${OWNER_ID}\n` : ''
  }
  await runServerCommand({ action: 'reset-owner', args: [], compose, print: msg => output.push(msg) })
  assert.deepEqual(calls.map(c => c.action), ['readOwner', 'resetOwnerPassword', 'endOwnerLinks'])
  assert.equal(calls[1].options.interactive, true)
  assert.deepEqual(calls[1].options.cliArgs, ['--expected-owner', OWNER_ID])
  assert.deepEqual(calls[2].options, { ownerId: OWNER_ID })
  assert.match(output.join('\n'), /sessions and open links were ended/i)
})

test('runServerCommand for reset-owner refuses when no owner exists or ID is invalid', async () => {
  const calls = []
  await assert.rejects(
    () => runServerCommand({
      action: 'reset-owner', args: [], print: () => {},
      compose: action => { calls.push(action); return '\n' },
    }),
    /no platform owner/i,
  )
  assert.deepEqual(calls, ['readOwner'])
})

test('runServerCommand for reset-owner does not end links if password update is rejected before write', async () => {
  const calls = []
  const compose = action => {
    calls.push(action)
    if (action === 'readOwner') return OWNER_ID
    if (action === 'resetOwnerPassword') {
      throw Object.assign(new Error('rejected'), { code: 'compose-failed', exitStatus: 1 })
    }
  }
  await assert.rejects(() => runServerCommand({ action: 'reset-owner', args: [], compose, print: () => {} }))
  assert.deepEqual(calls, ['readOwner', 'resetOwnerPassword'])
})

test('runServerCommand for reset-owner still ends links for the exact owner on audit failure, unknown outcome, and mid-update transfer', async () => {
  for (const [exitStatus, pattern] of [
    [10, /audit log entry could not be written/i],
    [11, /could not confirm.*check which password works/i],
    [12, /transferred during the update.*still has their old password/i],
  ]) {
    const calls = []
    const compose = (action, _service, options) => {
      calls.push({ action, options })
      if (action === 'readOwner') return OWNER_ID
      if (action === 'resetOwnerPassword') {
        throw Object.assign(new Error('partial'), { code: 'compose-failed', exitStatus })
      }
      return ''
    }
    await assert.rejects(
      () => runServerCommand({ action: 'reset-owner', args: [], compose, print: () => {} }),
      pattern,
    )
    assert.deepEqual(calls.map(c => c.action), ['readOwner', 'resetOwnerPassword', 'endOwnerLinks'])
    assert.deepEqual(calls[2].options, { ownerId: OWNER_ID })
  }
})

test('runServerCommand routes reset-password, convert-pictures, and mail-relay to compose', async () => {
  const calls = []
  const compose = (action, service, options) => {
    calls.push({ action, service, options })
    return ''
  }
  await runServerCommand({ action: 'reset-password', args: ['alice@company.example'], compose, print: () => {} })
  await runServerCommand({ action: 'convert-pictures', args: ['--convert'], compose, print: () => {} })
  await runServerCommand({ action: 'convert-pictures', args: ['--delete-originals'], compose, print: () => {} })
  await runServerCommand({ action: 'mail-relay', args: ['status'], compose, print: () => {} })
  await runServerCommand({ action: 'mail-relay', args: ['set', '--provider', 'brevo'], compose, print: () => {} })
  await runServerCommand({ action: 'mail-relay', args: ['set', '--provider', 'brevo', '--secret-stdin'], compose, print: () => {} })

  assert.deepEqual(calls, [
    { action: 'resetPassword', service: undefined, options: { cliArgs: ['alice@company.example'], interactive: false } },
    { action: 'convertPictures', service: undefined, options: { cliArgs: ['--convert'], interactive: false } },
    { action: 'convertPictures', service: undefined, options: { cliArgs: ['--delete-originals'], interactive: true } },
    { action: 'mailRelay', service: undefined, options: { cliArgs: ['status'], interactive: false } },
    { action: 'mailRelay', service: undefined, options: { cliArgs: ['set', '--provider', 'brevo'], interactive: true } },
    { action: 'mailRelay', service: undefined, options: { cliArgs: ['set', '--provider', 'brevo', '--secret-stdin'], interactive: false } },
  ])
})

test('runCompose passes interactive stdio for prompts, adds -T otherwise, and redacts secrets', t => {
  const etcDir = folder(t)
  writeSettings(etcDir, { address: 'a.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  const secrets = readSecrets(etcDir)
  const releaseDir = releaseFolder(t)
  const release = verifyRelease({ dir: releaseDir, tag: 'v1.4.0', run: () => ({ status: 0 }) })
  const calls = []
  const run = (file, args, options) => {
    calls.push({ file, args, options })
    return { status: 0, stdout: `token=${secrets.SERVICE_ROLE_KEY}\n`, stderr: '' }
  }

  runCompose({ etcDir, releaseDir, release, action: 'resetOwnerPassword', interactive: true, run })
  assert.equal(calls[0].options.stdio, 'inherit')
  assert.ok(!calls[0].args.includes('-T'))
  assert.deepEqual(calls[0].args.slice(-6), ['exec', 'api', 'python', '-m', 'policydesk_api.platform_cli', 'reset-owner-password'])

  const origWrite = process.stdout.write
  let written = ''
  process.stdout.write = chunk => { written += String(chunk); return true }
  t.after(() => { process.stdout.write = origWrite })

  runCompose({ etcDir, releaseDir, release, action: 'resetPassword', cliArgs: ['alice@company.com'], interactive: false, run })
  assert.ok(calls[1].args.includes('-T'))
  assert.equal(calls[1].args.at(-1), 'alice@company.com')
  assert.ok(!written.includes(secrets.SERVICE_ROLE_KEY))
  assert.match(written, /token=\[secret\]/)

  assert.throws(
    () => runCompose({ etcDir, releaseDir, release, action: 'status', cliArgs: ['--bad'], run }),
    error => error.code === 'bad-command',
  )
})

test('runCompose endOwnerLinks targets the exact passed ownerId via psql variable and stdin', t => {
  const etcDir = folder(t)
  writeSettings(etcDir, { address: 'a.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  const releaseDir = releaseFolder(t)
  const release = verifyRelease({ dir: releaseDir, tag: 'v1.4.0', run: () => ({ status: 0 }) })
  let seenArgs = []
  let seenOptions = {}
  const run = (_file, args, options) => {
    seenArgs = args
    seenOptions = options
    return { status: 0, stdout: '', stderr: '' }
  }
  assert.throws(
    () => runCompose({ etcDir, releaseDir, release, action: 'endOwnerLinks', run }),
    error => error.code === 'bad-command',
  )
  assert.throws(
    () => runCompose({ etcDir, releaseDir, release, action: 'endOwnerLinks', ownerId: 'not-a-uuid', run }),
    error => error.code === 'bad-command',
  )
  runCompose({ etcDir, releaseDir, release, action: 'endOwnerLinks', ownerId: OWNER_ID, run })
  assert.deepEqual(seenArgs.slice(-2), ['-v', 'owner_id=' + OWNER_ID])
  assert.ok(!seenArgs.includes('-c'))
  const sql = seenOptions.input
  assert.match(sql, /set_config\('zentra\.reset_owner_id', :'owner_id', true\)/)
  assert.doesNotMatch(sql, /platform_setup/)
  assert.match(sql, /delete from auth\.sessions where user_id = v_owner/)
  assert.match(sql, /purpose = 'email_confirmation' and verified_at is null/)
  assert.match(sql, /purpose = 'password_reset' and issuer = v_owner/)
  assert.match(sql, /delete from zentra_joins\.email_proofs/)
  assert.match(sql, /update public\.workspace_email_invites/)
  assert.match(sql, /perform public\.close_email/)
})

test('runCompose preserves non-zero exitStatus on compose-failed errors', t => {
  const etcDir = folder(t)
  writeSettings(etcDir, { address: 'a.company.com', connection: 'auto' })
  ensureSecrets(etcDir)
  const releaseDir = releaseFolder(t)
  const release = verifyRelease({ dir: releaseDir, tag: 'v1.4.0', run: () => ({ status: 0 }) })
  assert.throws(
    () => runCompose({
      etcDir, releaseDir, release, action: 'resetOwnerPassword', interactive: false,
      run: () => ({ status: 10, stdout: '', stderr: '' }),
    }),
    error => error.code === 'compose-failed' && error.exitStatus === 10,
  )
})
