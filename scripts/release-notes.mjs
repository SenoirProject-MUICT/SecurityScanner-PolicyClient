// `node scripts/release-notes.mjs v1.4.0`: the "Database changes" part of a release, written from
// the migrations added since the previous release. GitHub's "Generate release notes" button writes
// the rest (groups in .github/release.yml); docs/releasing.md explains the release steps.
//
// The app looks for a heading containing "Database changes" in the description (services/updates.py),
// so use --notes with --write to add that heading to an existing description, or print the section:
//
//   node scripts/release-notes.mjs v1.4.0
//   node scripts/release-notes.mjs v1.4.0 --previous v1.3.0 --notes notes.md --write
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { MIGRATIONS_DIR } from './release/migrations.mjs'
import { databaseChangesSection, ensureDatabaseHeading } from './release/notes.mjs'
import { parseTag } from './release/tag.mjs'

function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
  return result.stdout.trim()
}

function localPreviousTag(tag) {
  try {
    return git('tag', '--list', 'v*.*.*', '--merged', tag, '--sort=-version:refname')
      .split('\n')
      .filter(Boolean)
      .find((name) => parseTag(name) && name !== tag) ?? null
  } catch {
    return null
  }
}

function addedMigrations(tag, previous) {
  if (previous) {
    return git('diff', '--name-only', '--no-renames', '--diff-filter=A', `${previous}..${tag}`, '--', MIGRATIONS_DIR)
      .split('\n')
      .filter(Boolean)
  }
  return git('ls-tree', '-r', '--name-only', tag, '--', MIGRATIONS_DIR)
    .split('\n')
    .filter((name) => name.endsWith('.sql'))
}

function main() {
  let values, positionals
  try {
    ({ values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        previous: { type: 'string' },
        notes: { type: 'string' },
        write: { type: 'boolean' },
      },
    }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  const tag = positionals[0]
  if (!tag || !parseTag(tag)) {
    console.error('Usage: node scripts/release-notes.mjs vX.Y.Z [--previous vX.Y.Z|none] [--notes file [--write]]')
    console.error(`${tag ?? 'Missing tag'} must look like vX.Y.Z (for example v1.4.0).`)
    process.exit(1)
  }
  try {
    git('rev-parse', '--verify', '-q', `refs/tags/${tag}`)
  } catch {
    console.error(`There is no tag ${tag} in this clone. Fetch the tags, or create the release tag.`)
    process.exit(1)
  }

  let previous
  if (Object.hasOwn(values, 'previous')) {
    const value = values.previous?.trim() ?? ''
    if (value && value !== 'none') {
      if (!parseTag(value)) {
        console.error(`--previous ${value} must be a vX.Y.Z release tag or "none".`)
        process.exit(1)
      }
      previous = value
    } else {
      previous = null
    }
  } else {
    previous = localPreviousTag(tag)
  }

  let added
  try {
    added = addedMigrations(tag, previous)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }

  if (!values.notes) {
    const section = databaseChangesSection(added)
    if (section) console.log(section)
    return
  }

  let current = ''
  try {
    current = readFileSync(values.notes, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`::error::Could not read ${values.notes}: ${error.message}`)
      process.exit(1)
    }
  }
  const result = ensureDatabaseHeading(current, added)
  if (values.write) {
    if (result.changed) writeFileSync(values.notes, result.notes)
    console.log(result.changed ? 'changed' : 'unchanged')
  } else {
    console.log(result.notes)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
