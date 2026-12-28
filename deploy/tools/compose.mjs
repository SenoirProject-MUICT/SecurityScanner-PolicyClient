import { channel } from 'node:diagnostics_channel'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { complete, readSecrets, readSettings, writeImages } from './config.mjs'
import { checkFiles, fail } from './release.mjs'
import { cleanEnv, isVerified } from './verify.mjs'

const start = ['up', '--quiet-pull', '--detach', '--wait', '--wait-timeout', '600', '--no-build']
const actions = {
  private: [...start, 'api'],
  mark: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c',
    "insert into public.feature_flags (key, enabled) values ('openRegistration', false) on conflict (key) do update set enabled = false"],
  code: ['exec', '-T', 'api', 'python', '-m', 'policydesk_api.platform_cli', 'setup-code'],
  check: ['config', '--quiet'],
  pull: ['pull', '--quiet'],
  up: ['up', '--quiet-pull', '--detach', '--wait', '--wait-timeout', '600', '--no-build', '--remove-orphans'],
  stop: ['stop'],
  down: ['down'],
  status: ['ps', '--all'],
  logs: ['logs', '--no-color', '--tail', '100'],
}
// Compose service names, and what the person installing calls them.
const names = {
  db: 'database', auth: 'sign-in service', storage: 'file service', rest: 'data service',
  router: 'internal router', migrate: 'database update', api: 'app server', jobs: 'background jobs', web: 'web server',
}
const services = Object.keys(names)

const hints = {
  check: 'Check the server settings and release files.',
  pull: 'Check the network, registry access and free disk space.',
  up: 'Check the service logs and whether the ports are free.',
}

function composeFailure(action, { error, status, signal, stderr }) {
  if (action === 'private') {
    const service = /zentra-([a-z]+)-[0-9]+ (?:is unhealthy|exited|Error|failed)/i.exec(stderr)?.[1]
    fail('compose-failed', services.includes(service)
      ? `Zentra could not start the ${names[service]}. To see its log, run: sudo docker logs --tail 50 zentra-${service}-1`
      : 'Zentra could not start the server. To find the part that failed, run: sudo docker ps -a')
  }
  if (error?.code === 'ENOENT') fail('compose-failed', 'Docker was not found in the tools image.')
  if (error?.code === 'ENOBUFS') fail('compose-failed', 'Compose output exceeded the 8 MiB limit. Select one service.')
  const reason = Number.isInteger(status) ? 'exit code ' + status : signal ? 'interrupted' : 'could not start'
  const hint = hints[action] ?? 'Check that Docker is running and its socket is accessible.'
  fail('compose-failed', `Compose ${action} failed (${reason}). ${hint}`)
}

function directory(value) {
  return typeof value === 'string' && /^\/[a-zA-Z0-9_./-]+$/.test(value)
    && path.resolve(value) === value
}

export function runCompose({ etcDir, releaseDir, release, action, service, run = spawnSync }) {
  if (!directory(etcDir) || !directory(releaseDir) || typeof action !== 'string' || !Object.hasOwn(actions, action)
    || (service !== undefined && (action !== 'logs' || !services.includes(service)))) fail('bad-command')
  const settings = readSettings(etcDir)
  const secrets = readSecrets(etcDir)
  if (!settings || !complete(secrets)) fail('not-set-up')
  if (!isVerified(release)) fail('signature')
  checkFiles(releaseDir, release)
  writeImages(releaseDir, release)
  const overlay = settings.ZENTRA_CONNECTION === 'proxy' ? 'compose.proxy.yml' : 'compose.ports.yml'
  const args = ['compose', '--project-name', 'zentra', '--project-directory', releaseDir,
    '--env-file', path.join(etcDir, 'settings.env'), '--env-file', path.join(etcDir, 'secrets.env'),
    '--env-file', path.join(releaseDir, 'images.env'), '--file', path.join(releaseDir, 'compose.yml'),
    '--file', path.join(releaseDir, overlay), ...actions[action]]
  if (service) args.push(service)
  // A pull can generate unbounded progress output even without a terminal.
  const capture = ['logs', 'status', 'code'].includes(action)
  const result = run('docker', args, {
    env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', capture || action === 'private' ? 'pipe' : 'ignore', action === 'private' ? 'pipe' : 'ignore'],
  })
  function redact(output) {
    for (const secret of Object.values(secrets)) output = output.replaceAll(secret, '[secret]')
    return output
  }
  if (action === 'private') {
    const diagnostics = channel('zentra.compose')
    if (diagnostics.hasSubscribers) diagnostics.publish(redact([result.stdout, result.stderr].join('\n')).slice(-3000))
  }
  if (result.status !== 0 || result.error) composeFailure(action, result)
  return capture ? redact(result.stdout) : ''
}
