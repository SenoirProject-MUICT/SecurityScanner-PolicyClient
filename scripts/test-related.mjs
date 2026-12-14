#!/usr/bin/env node
/**
 * Run only the Playwright specs for one feature area, against the mock projects.
 *
 *   pnpm test:related onboarding
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'

const testDir = 'tests/e2e'
const area = process.argv[2]
const areas = readdirSync(testDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'support')
  .map((entry) => entry.name)
  .sort()

if (!area || !areas.includes(area)) {
  console.error(area ? `Unknown area "${area}".` : 'Name the area to run.')
  console.error(`\nValid areas:\n  ${areas.join('\n  ')}`)
  console.error('\nExample: pnpm test:related onboarding')
  process.exit(1)
}

console.log(`Running Playwright specs in ${testDir}/${area} (projects: mock, mock-mobile)…`)
const result = spawnSync(
  'pnpm',
  ['exec', 'playwright', 'test', '--project=mock', '--project=mock-mobile', path.join(testDir, area), ...process.argv.slice(3)],
  { stdio: 'inherit' },
)
process.exit(result.status ?? 1)
