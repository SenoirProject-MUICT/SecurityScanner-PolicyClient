// Migration rules for a release: files that were part of a finished release may never be edited
// or deleted. Added files are fine and get listed under "Database changes" in the notes.
//
//   node scripts/release/migrations.mjs --previous v1.3.0 --current HEAD [--output migrations.json]
//   prints {"added":[...],"edited":[...],"deleted":[...]} and fails if a used migration changed
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const MIGRATIONS_DIR = 'apps/backend/supabase/migrations'

export function diffMigrations(before = {}, after = {}) {
  const beforeNames = Object.keys(before)
  const afterNames = Object.keys(after)
  return {
    added: afterNames.filter((name) => !Object.hasOwn(before, name)).sort(),
    edited: beforeNames.filter((name) => Object.hasOwn(after, name) && before[name] !== after[name]).sort(),
    deleted: beforeNames.filter((name) => !Object.hasOwn(after, name)).sort(),
  }
}

// The migration files (name -> Git blob hash) at a ref, or an empty map for the first release.
export function gitMigrationTree(ref, { cwd = process.cwd() } = {}) {
  if (!ref || ref === 'none') return {}
  const result = spawnSync('git', ['ls-tree', '-r', ref, '--', MIGRATIONS_DIR], { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`Could not read migrations at ${ref}: ${result.stderr.trim() || 'ref not found'}`)
  }
  const map = {}
  for (const line of result.stdout.split('\n')) {
    if (!line) continue
    const match = /^\d+ blob ([a-f0-9]+)\t(.+)$/.exec(line)
    if (!match) continue
    const file = match[2]
    if (!file.startsWith(`${MIGRATIONS_DIR}/`)) continue
    map[path.basename(file)] = match[1]
  }
  return map
}

function main() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      previous: { type: 'string' },
      current: { type: 'string', default: 'HEAD' },
      output: { type: 'string' },
    } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  if (!values.previous) {
    console.error('Usage: node scripts/release/migrations.mjs --previous <tag|none> --current <ref> [--output file]')
    process.exit(1)
  }
  let diff
  try {
    const before = gitMigrationTree(values.previous)
    const after = gitMigrationTree(values.current)
    diff = diffMigrations(before, after)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  const json = `${JSON.stringify(diff, null, 2)}\n`
  if (values.output) writeFileSync(values.output, json)
  console.log(json.trimEnd())
  if (diff.edited.length || diff.deleted.length) {
    for (const name of [...diff.edited, ...diff.deleted]) {
      console.error(`::error::Used migration ${name} was edited or deleted after a release. Never edit or delete a released migration; add a new migration and publish a higher version.`)
    }
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
