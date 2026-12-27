import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { authDifferences, rightsDifferences } from '../../../deploy/ci/parity.mjs'

const project = process.env.PARITY_CLI_PROJECT
if (!project?.match(/^pd-fresh-[a-f0-9]{6}$/)) throw new Error('Expected a fresh CLI project')

function docker(args: string[], input?: string) {
  return execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()
}

const reference = (service: string) => `supabase_${service}_${project}`
const server = (service: string) => docker(['compose', '-f', 'deploy/compose.yml', 'ps', '-q', service])

test('server runs the CLI versions of the Supabase images @regression', () => {
  for (const service of ['db', 'auth', 'rest', 'storage']) {
    const image = (id: string) => docker(['inspect', '--format', '{{.Image}}', id])
    expect(image(server(service)), service).toBe(image(reference(service)))
  }
})

test('server and CLI have the same database rights and row policies @regression', () => {
  const sql = readFileSync('deploy/ci/rights.sql', 'utf8')
  function snapshot(id: string) {
    const output = docker(['exec', '-i', id, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], sql)
    const rows = output.split('\n').map(line => JSON.parse(line) as string[])
    for (const kind of ['schema', 'table', 'sequence', 'function', 'default', 'rls', 'policy']) {
      expect(rows.some(row => row[0] === kind), 'missing ' + kind).toBe(true)
    }
    for (const name of ['anon', 'authenticated', 'service_role']) {
      for (const schema of ['public', 'storage', 'auth']) {
        expect(rows.some(row => row[0] === 'table' && row[1] === schema && row[2] === name), schema + ' ' + name).toBe(true)
      }
    }
    return rows
  }
  expect(rightsDifferences(snapshot(reference('db')), snapshot(server('db')))).toEqual([])
})

test('Compose matches the effective Auth policy from config.toml @regression', () => {
  // Compare after the CLI resolves defaults and translates the TOML into GoTrue settings.
  // Never print container environments, which include keys and connection strings.
  const keys = [
    'DISABLE_SIGNUP', 'EXTERNAL_EMAIL_ENABLED', 'EXTERNAL_PHONE_ENABLED', 'EXTERNAL_ANONYMOUS_USERS_ENABLED',
    'JWT_EXP', 'JWT_ADMIN_ROLES', 'JWT_AUD', 'JWT_DEFAULT_GROUP_NAME',
    'MAILER_AUTOCONFIRM', 'MAILER_SECURE_EMAIL_CHANGE_ENABLED', 'MAILER_OTP_LENGTH', 'MAILER_OTP_EXP',
    'PASSWORD_MIN_LENGTH', 'PASSWORD_REQUIRED_CHARACTERS', 'SECURITY_MANUAL_LINKING_ENABLED',
    'SECURITY_REFRESH_TOKEN_ROTATION_ENABLED', 'SECURITY_REFRESH_TOKEN_REUSE_INTERVAL',
    'SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION', 'SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD',
  ].map(key => 'GOTRUE_' + key)
  function settings(id: string) {
    const env: string[] = JSON.parse(docker(['inspect', '--format', '{{json .Config.Env}}', id]))
    return Object.fromEntries(keys.map(key => {
      const entry = env.find(line => line.startsWith(key + '='))
      if (entry === undefined) throw new Error('Missing ' + key)
      return [key, entry.slice(key.length + 1)]
    }))
  }
  expect(authDifferences(settings(reference('auth')), settings(server('auth')))).toEqual([])
})
