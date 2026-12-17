// Fails a pull request that adds a migration older than the newest one on the base branch. The Supabase
// CLI refuses to apply such a file to a database that already applied newer migrations, which stops
// "pnpm start" with "Found local migration files to be inserted before the last migration on remote
// database". Run by the Database CI job on every pull request; existing files are never flagged.
// Usage: node scripts/check-migration-order.mjs [--base <ref>]   (default: NX_BASE, then origin/main)
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

export const MIGRATIONS = 'apps/backend/supabase/migrations'

// The timestamp part of a migration file name, or null when the name has none.
export function migrationTimestamp(name) {
  return /^(\d{1,14})_/.exec(path.basename(name))?.[1] ?? null
}

// The file with the newest timestamp, or null when none of the files is named like a migration.
export function newestMigration(files) {
  let newest = null
  for (const file of files) {
    const timestamp = migrationTimestamp(file)
    if (timestamp !== null && (!newest || BigInt(timestamp) > BigInt(newest.timestamp))) newest = { file, timestamp }
  }
  return newest
}

// Groups of files that share one version. The Supabase CLI keys applied migrations by version, so a
// second file with the same version breaks a fresh database ("duplicate key ... schema_migrations").
export function findDuplicateVersions(files) {
  const byVersion = new Map()
  for (const file of files) {
    const timestamp = migrationTimestamp(file)
    if (timestamp !== null) byVersion.set(timestamp, [...(byVersion.get(timestamp) ?? []), file])
  }
  return [...byVersion].filter(([, group]) => group.length > 1).map(([timestamp, group]) => ({ timestamp, files: group }))
}

// The added files that would run before a migration that is already on the base branch. Files that
// are already there never count as additions, so the caller cannot accidentally flag them.
export function findOutOfOrderAdditions({ added, base }) {
  const newest = newestMigration(base)
  if (!newest) return []
  const known = new Set(base)
  return added.filter((file) => !known.has(file)).filter((file) => {
    const timestamp = migrationTimestamp(file)
    return timestamp !== null && BigInt(timestamp) < BigInt(newest.timestamp)
  })
}

// The command-line part runs only when this file is the script being run, not when the tests import it.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: options } = parseArgs({ options: { base: { type: 'string' } } })
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dir = path.join(root, ...MIGRATIONS.split('/'))
  if (!existsSync(dir)) {
    console.error(`No ${MIGRATIONS} directory; run this from a checkout of the repository.`)
    process.exit(1)
  }
  // An explicitly named ref must exist; the defaults fall back until one is found.
  const wanted = options.base ? [options.base] : [process.env.NX_BASE, 'origin/main', 'main'].filter(Boolean)
  let resolved = null
  let usedRef = ''
  for (const ref of wanted) {
    const result = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (result.ok) { resolved = result.out; usedRef = ref; break }
  }
  if (!resolved) {
    if (options.base || process.env.NX_BASE) {
      console.error(`Could not find ${options.base ?? process.env.NX_BASE} to compare migrations with.`)
      process.exit(1)
    }
    console.log('No branch to compare migrations with here, so their order is not checked.')
    process.exit(0)
  }

  const base = git(root, ['ls-tree', '-r', '--name-only', resolved, '--', MIGRATIONS]).out.split('\n').filter(Boolean)
  const local = readdirSync(dir).filter((name) => name.endsWith('.sql')).map((name) => `${MIGRATIONS}/${name}`)
  const duplicates = findDuplicateVersions(local)
  if (duplicates.length) {
    for (const { timestamp, files } of duplicates) {
      console.error(`::error file=${files[0]}::Migrations ${files.map((f) => path.basename(f)).join(' and ')} share the version ${timestamp}. Give each migration its own timestamp.`)
    }
    process.exit(1)
  }
  const offenders = findOutOfOrderAdditions({ added: local, base })
  const newest = newestMigration(base)

  if (offenders.length) {
    for (const file of offenders) {
      console.error(`::error file=${file}::${path.basename(file)} would run before ${path.basename(newest.file)}, the newest migration on ${usedRef}. Rename your migration so its timestamp is newer than ${path.basename(newest.file)}.`)
    }
    console.error(`Migrations must move forward: rename the file${offenders.length > 1 ? 's' : ''} above so its timestamp is newer than ${path.basename(newest.file)}.`)
    process.exit(1)
  }
  console.log(`Migration order OK: ${local.length} file${local.length === 1 ? '' : 's'}, nothing older than ${newest ? path.basename(newest.file) : 'the first one'}.`)
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() }
}
