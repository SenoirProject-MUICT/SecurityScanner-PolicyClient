#!/usr/bin/env node
// Runs the unit tests. Every apps/client/src/**/*.test.mjs is found by itself, so a new test file
// never needs to be added to a list, plus scripts/version-diff.test.mjs. Fails when no client test
// file is found, instead of passing with zero tests.
//   pnpm test:unit
import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const CLIENT_TEST_GLOB = 'apps/client/src/**/*.test.mjs'
export const EXTRA_TESTS = ['scripts/version-diff.test.mjs']

export function testFiles({ glob = globSync, pattern = CLIENT_TEST_GLOB } = {}) {
  const files = glob(pattern).sort()
  if (files.length === 0) throw new Error(`No unit test files found matching ${pattern}`)
  return [...files, ...EXTRA_TESTS]
}

function main() {
  let files
  try {
    files = testFiles()
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
  const result = spawnSync(process.execPath, [
    '--experimental-strip-types',
    '--disable-warning=ExperimentalWarning',
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    '--test',
    ...files,
  ], { stdio: 'inherit' })
  if (result.error) {
    console.error(result.error.message)
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
