import { channel } from 'node:diagnostics_channel'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import fs from 'node:fs'
import { verifyRelease } from './verify.mjs'
import { folder, releaseFolder } from './fixtures.mjs'
import { runCompose } from './compose.mjs'
import { ensureSecrets, readSecrets, writeSettings } from './config.mjs'

const refused = code => error => error.code === code

function server(t, connection = 'auto', address = 'a.company.com') {
  const etcDir = folder(t)
  writeSettings(etcDir, { address, connection, trustedProxy: connection === 'proxy' ? '172.18.0.1' : undefined })
  ensureSecrets(etcDir)
  const releaseDir = releaseFolder(t)
  const release = verifyRelease({ dir: releaseDir, tag: 'v1.4.0', run: () => ({ status: 0 }) })
  return { etcDir, releaseDir, release }
}
const record = (calls, result = {}) => (file, args, options) => {
  calls.push({ file, args, options })
  return { status: 0, stdout: '', stderr: '', ...result }
}

test('Compose is started without a shell, with fixed arguments and a clean environment', t => {
  const where = server(t)
  const calls = []
  process.env.SITE_URL = 'https://evil.example'
  t.after(() => delete process.env.SITE_URL)
  runCompose({ ...where, action: 'up', run: record(calls) })

  const [{ file, args, options }] = calls
  assert.equal(file, 'docker')
  const at = name => path.join(where.releaseDir, name)
  const etc = name => path.join(where.etcDir, name)
  assert.deepEqual(args, ['compose', '--project-name', 'zentra', '--project-directory', where.releaseDir,
    '--env-file', etc('settings.env'), '--env-file', etc('secrets.env'), '--env-file', at('images.env'),
    '--file', at('compose.yml'), '--file', at('compose.ports.yml'),
    'up', '--detach', '--wait', '--wait-timeout', '600', '--no-build', '--remove-orphans'])
  assert.equal(options.shell, undefined)
  // A variable in the environment would win over the settings files.
  assert.deepEqual(Object.keys(options.env).sort(), ['DOCKER_HOST', 'HOME', 'PATH'])
  // No secret in the command line or the environment.
  const seen = JSON.stringify([args, options.env])
  for (const value of Object.values(readSecrets(where.etcDir))) assert.ok(!seen.includes(value))
})

test('behind a company proxy the proxy file is used', t => {
  const where = server(t, 'proxy')
  const calls = []
  runCompose({ ...where, action: 'stop', run: record(calls) })
  assert.ok(calls[0].args.includes(path.join(where.releaseDir, 'compose.proxy.yml')))
  assert.ok(!calls[0].args.includes(path.join(where.releaseDir, 'compose.ports.yml')))
})

test('only known actions and services, and data is never removed', t => {
  const where = server(t)
  const calls = []
  for (const action of ['check', 'pull', 'up', 'stop', 'down', 'status', 'logs']) {
    runCompose({ ...where, action, run: record(calls) })
  }
  for (const { args } of calls) {
    for (const word of ['--volumes', '-v', 'rm', 'exec', 'run']) assert.ok(!args.includes(word), word)
  }
  runCompose({ ...where, action: 'logs', service: 'api', run: record(calls) })
  assert.equal(calls.at(-1).args.at(-1), 'api')
  for (const [action, service] of [['exec'], ['constructor'], ['logs', '--follow'], ['logs', 'nope'], ['up', 'api']]) {
    assert.throws(() => runCompose({ ...where, action, service, run: () => assert.fail('ran') }),
      refused('bad-command'), `${action} ${service}`)
  }
})

test('secrets are removed from output and errors', t => {
  const where = server(t)
  const { DB_PASSWORD, SERVICE_ROLE_KEY } = readSecrets(where.etcDir)
  const leak = `bad url postgres://x:${DB_PASSWORD}@db and ${SERVICE_ROLE_KEY}`
  assert.equal(runCompose({ ...where, action: 'logs', run: record([], { stdout: leak }) }),
    'bad url postgres://x:[secret]@db and [secret]')
  assert.throws(() => runCompose({ ...where, action: 'up', run: record([], { status: 1, stderr: leak }) }), error => {
    assert.equal(error.code, 'compose-failed')
    assert.match(error.message, /up.*exit code 1.*logs/)
    assert.ok(!(error.message + error.stack + JSON.stringify(error)).includes(DB_PASSWORD))
    return true
  })
  assert.throws(() => runCompose({ ...where, action: 'up', run: record([], { status: null, error: new Error('ENOENT') }) }),
    refused('compose-failed'))
})

test('nothing is started without settings and secrets', t => {
  const where = { etcDir: folder(t), releaseDir: folder(t) }
  assert.throws(() => runCompose({ ...where, action: 'up', run: () => assert.fail('ran') }), refused('not-set-up'))
  assert.throws(() => runCompose({ ...server(t), releaseDir: '--help', action: 'up', run: () => assert.fail('ran') }),
    refused('bad-command'))
})

test('unsigned releases and changes after verification cannot reach Docker', t => {
  const where = { ...server(t), action: 'up', run: () => assert.fail('ran') }
  assert.throws(() => runCompose({ ...where, release: { ...where.release } }), refused('signature'))
  fs.writeFileSync(path.join(where.releaseDir, 'compose.yml'), 'changed')
  assert.throws(() => runCompose(where), refused('changed-file'))
})

test('Docker pull and startup output is inherited instead of buffered or discarded', t => {
  const where = server(t)
  for (const action of ['pull', 'up']) {
    const calls = []
    runCompose({ ...where, action, run: record(calls) })
    assert.ok(!calls[0].args.includes('--quiet'))
    assert.ok(!calls[0].args.includes('--quiet-pull'))
    assert.equal(calls[0].options.stdio, 'inherit')
  }
})

test('application image pulls expose Docker progress and diagnostics directly', t => {
  const where = server(t)
  const calls = []
  runCompose({ ...where, action: 'pull', run: record(calls) })
  const pullAt = calls[0].args.lastIndexOf('pull')
  assert.deepEqual(calls[0].args.slice(pullAt), ['pull', '--policy', 'missing'])
  assert.deepEqual(calls[0].options.stdio, 'inherit')
})

test('Compose failures identify the action and next step without raw diagnostics', t => {
  const where = server(t)
  for (const [action, result, reason] of [
    ['pull', { status: 1 }, /pull.*exit code 1.*registry/],
    ['check', { status: null, error: { code: 'ENOENT' } }, /Docker.*not found/],
    ['logs', { status: null, error: { code: 'ENOBUFS' } }, /output.*limit/],
  ]) {
    const run = record([], { ...result, stderr: 'private detail' })
    assert.throws(() => runCompose({ ...where, action, run }), error =>
      error.code === 'compose-failed' && reason.test(error.message) && !error.message.includes('private detail'))
  }
})

test('private startup runs through the API before web and writes the registration flag', t => {
  const where = server(t)
  const calls = []
  for (const action of ['private', 'mark', 'code']) runCompose({ ...where, action, run: record(calls) })
  assert.equal(calls[0].args.at(-1), 'api')
  assert.match(calls[1].args.at(-1), /openRegistration.*false/)
  assert.deepEqual(calls[2].args.slice(-4), ['python', '-m', 'policydesk_api.platform_cli', 'setup-code'])
})

test('private startup reports the failed service and never prints raw output', t => {
  const where = server(t)
  const calls = []
  const stderr = 'dependency failed to start: container zentra-db-1 is unhealthy\n' + readSecrets(where.etcDir).DB_PASSWORD
  assert.throws(() => runCompose({ ...where, action: 'private', run: record(calls, { status: 1, stderr }) }),
    error => error.message.includes('database') && !error.message.includes('socket') && !error.message.includes(stderr.split('\n')[1]))
  assert.equal(calls[0].options.stdio[2], 'pipe')
})

test('CI diagnostics redact both streams of failed startup', t => {
  const where = server(t)
  const secret = readSecrets(where.etcDir).JWT_SECRET
  const stdout = 'Starting ' + secret
  const stderr = 'Container zentra-db-1 Error ' + secret
  const diagnostics = channel('zentra.compose')
  let output
  const collect = text => { output = text }
  diagnostics.subscribe(collect)
  t.after(() => diagnostics.unsubscribe(collect))
  assert.throws(() => runCompose({ ...where, action: 'private', run: record([], { status: 1, stdout, stderr }) }))
  assert.equal(output, 'Starting [secret]\nContainer zentra-db-1 Error [secret]')
})

test('a failed start names the part in plain words and how to see its log', t => {
  const where = server(t)
  const message = stderr => {
    try { runCompose({ ...where, action: 'private', run: record([], { status: 1, stderr }) }) } catch (error) {
      return error.message
    }
    assert.fail('no error')
  }
  assert.equal(message('dependency failed to start: container zentra-auth-1 is unhealthy'),
    'Zentra could not start the sign-in service. To see its log, run: sudo docker logs --tail 50 zentra-auth-1')
  assert.match(message('container zentra-db-1 is unhealthy'), /start the database\..* zentra-db-1$/)
  assert.equal(message('no space left on device'),
    'Zentra could not start the server. To find the part that failed, run: sudo docker ps -a')
})

test('address cutover actions restart single services and endLinks cleans old links safely', t => {
  const where = server(t)
  const calls = []
  for (const action of ['restartWeb', 'restartApi', 'restartJobs', 'endLinks']) {
    runCompose({ ...where, action, run: record(calls) })
  }
  assert.deepEqual(calls[0].args.slice(-2), ['--no-build', 'web'])
  assert.ok(calls[0].args.includes('--no-deps'))
  assert.ok(calls[0].args.includes('--force-recreate'))
  assert.deepEqual(calls[1].args.slice(-2), ['--no-build', 'api'])
  assert.deepEqual(calls[2].args.slice(-2), ['--no-build', 'jobs'])

  const sql = calls[3].args.at(-1)
  assert.match(sql, /to_regclass\('public\.email_outbox'\)/)
  assert.match(sql, /close_email\(v_job, 'cancelled', 'address_changed'\)/)
  assert.match(sql, /purpose in \('invite', 'password_reset', 'email_confirmation', 'registration'\)/)
  assert.match(sql, /public\.workspace_email_invites/)
  assert.match(sql, /zentra_proofs\.accounts/)
  assert.match(sql, /verified_at is null/)
  assert.match(sql, /zentra_joins\.email_proofs/)
  assert.match(sql, /delete from auth\.sessions/)
  assert.doesNotMatch(sql, /workspace_join_codes/)
})

test('restartWeb accepts a validated IPv4 candidateSni override only for restartWeb', t => {
  const where = server(t, 'http', '192.168.1.20')
  const calls = []
  runCompose({ ...where, action: 'restartWeb', candidateSni: '192.168.1.30', run: record(calls) })
  assert.equal(calls[0].options.env.ZENTRA_DEFAULT_SNI, '192.168.1.30')
  assert.throws(
    () => runCompose({ ...where, action: 'restartApi', candidateSni: '192.168.1.30', run: () => assert.fail('ran') }),
    refused('bad-command'),
  )
  assert.throws(
    () => runCompose({ ...where, action: 'restartWeb', candidateSni: 'not-an-ip.company.com', run: () => assert.fail('ran') }),
    refused('bad-command'),
  )
})
