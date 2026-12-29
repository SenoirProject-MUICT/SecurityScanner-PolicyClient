// Which changes start the "help" CI job. Needs the installed workspace (Nx), so it runs in that job
// rather than with the other CI script tests, which install nothing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

const affected = (...files) => JSON.parse(execFileSync('pnpm', ['-s', 'nx', 'show', 'projects', '--affected', '--json', `--files=${files.join(',')}`], {
  encoding: 'utf8',
  env: { ...process.env, NX_DAEMON: 'false' },
  stdio: ['ignore', 'pipe', 'inherit'],
})).sort()

test('a change to only docs/help or docs/help-th starts the help check, and no browser or database tests', () => {
  assert.deepEqual(affected('docs/help/api/list.md'), ['help'])
  assert.deepEqual(affected('docs/help/README.md', 'docs/help/scanner/README.md', 'docs/help/api/images/new.png'), ['help'])
  assert.deepEqual(affected('docs/help-th/api/README.md'), ['help-th'])
})

test('a change to the renderer or the checker starts it too', () => {
  assert.deepEqual(affected('scripts/help/render.mjs'), ['help', 'help-th'])
})

test('a change to other documentation starts nothing', () => {
  assert.deepEqual(affected('docs/policies-api.md', 'README.md', 'apps/client/README.md', '.agents/notes.md'), [])
})
