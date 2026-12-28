import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { complete, readSecrets, readSettings, writeImages } from './config.mjs'
import { checkFiles, fail } from './release.mjs'
import { cleanEnv, isVerified } from './verify.mjs'

const actions = {
  check: ['config', '--quiet'],
  pull: ['pull'],
  up: ['up', '--detach', '--wait', '--wait-timeout', '600', '--no-build', '--remove-orphans'],
  stop: ['stop'],
  down: ['down'],
  status: ['ps', '--all'],
  logs: ['logs', '--no-color', '--tail', '100'],
}
const services = ['db', 'auth', 'storage', 'rest', 'router', 'migrate', 'api', 'jobs', 'web']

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
  const result = run('docker', args, {
    env: { ...cleanEnv, DOCKER_HOST: 'unix:///var/run/docker.sock' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0 || result.error) fail('compose-failed', 'Zentra could not run Compose. Output hidden [secret].')
  if (action !== 'logs' && action !== 'status') return ''
  let output = result.stdout
  for (const secret of Object.values(secrets)) output = output.replaceAll(secret, '[secret]')
  return output
}
