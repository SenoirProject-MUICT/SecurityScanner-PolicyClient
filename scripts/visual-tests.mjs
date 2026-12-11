#!/usr/bin/env node
// Runs the visual tests inside the official Playwright Docker image, so screenshots are identical
// on every computer and on CI. Extra arguments go to `playwright test`.
//   pnpm test:visual                 compare with the approved images
//   pnpm test:visual:update          write new approved images, then check them three times
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
// The image carries the browsers for exactly one Playwright version, so it follows package.json.
const image = `mcr.microsoft.com/playwright:v${manifest.devDependencies['@playwright/test']}-noble`

const args = process.argv.slice(2).filter((arg) => arg !== '--')
const update = args.includes('--update')
const rest = args.filter((arg) => arg !== '--update')
const config = ['-c', 'playwright.visual.config.ts']
const runs = update
  ? [['test', ...config, '--update-snapshots=changed', ...rest], ['test', ...config, '--repeat-each=3', ...rest]]
  : [['test', ...config, ...rest]]

const run = (command, commandArgs) => spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' }).status ?? 1

// Already inside the image (as on CI): run Playwright directly.
if (process.platform === 'linux' && existsSync('/ms-playwright')) {
  for (const playwrightArgs of runs) {
    const status = run('node_modules/.bin/playwright', playwrightArgs)
    if (status !== 0) process.exit(status)
  }
  process.exit(0)
}

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  console.error('Visual tests need Docker (Docker Desktop, OrbStack or Docker Engine). Start it and try again.')
  process.exit(1)
}

// Linux packages differ from the ones on this computer, so they live in Docker volumes,
// one set per checkout, and never touch your own node_modules.
const checkout = createHash('sha256').update(root).digest('hex').slice(0, 10)
const volume = (name, target) => ['-v', `policydesk-visual-${name}:${target}`]
const owner = process.getuid ? `${process.getuid()}:${process.getgid()}` : ''
const shell = `
set -e
export COREPACK_HOME=/cache/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
corepack enable
pnpm config set store-dir /cache/pnpm-store >/dev/null
pnpm install --frozen-lockfile --reporter=append-only
status=0
for index in $(seq 0 $((RUNS - 1))); do
  # Two evals: the first reads RUN_<index>, the second applies the quoting inside it.
  eval "arguments=\\$RUN_$index"
  eval "node_modules/.bin/playwright $arguments" || { status=$?; break; }
done
# On Linux, files written by the container would otherwise belong to root.
if [ -n "$OWNER" ]; then chown -R "$OWNER" tests/visual test-results playwright-report 2>/dev/null || true; fi
exit $status
`
const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`

process.exit(run('docker', [
  'run', '--rm', '--init', '--ipc=host', '--platform', 'linux/amd64',
  ...(process.env.AO_SESSION_ID ? ['--label', `ao.session=${process.env.AO_SESSION_ID}`] : []),
  '-v', `${root}:/work`, '-w', '/work',
  ...volume(`${checkout}-root`, '/work/node_modules'),
  ...volume(`${checkout}-client`, '/work/apps/client/node_modules'),
  ...volume(`${checkout}-backend`, '/work/apps/backend/node_modules'),
  ...volume('cache', '/cache'),
  '-e', `OWNER=${process.platform === 'linux' ? owner : ''}`,
  '-e', `RUNS=${runs.length}`,
  ...runs.flatMap((playwrightArgs, index) => ['-e', `RUN_${index}=${playwrightArgs.map(quote).join(' ')}`]),
  image, 'bash', '-c', shell,
]))
