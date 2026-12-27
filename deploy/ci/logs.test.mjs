import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('logs.sh', import.meta.url))
// Runs the check against a stand-in for "compose logs".
const check = compose => spawnSync('bash', ['-c', `
  set -euo pipefail
  compose() { ${compose}; }
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  source "$1"
  logs_hold_no_secret DB_PASSWORD`, 'bash', script], { env: { ...process.env, DB_PASSWORD: 'hunter2' } }).status

test('passes only logs that could be read, are not empty and hold no secret', () => {
  assert.equal(check('echo "api ready"'), 0)
  assert.notEqual(check('echo "api ready"; return 1'), 0, 'compose logs failed')
  assert.notEqual(check('true'), 0, 'empty log')
  assert.notEqual(check('echo "password is hunter2"'), 0, 'secret in the log')
})
