// Builds release.json for a release. The shape is validated with deploy/tools/release.mjs, the same
// parser a server uses, so the release workflow and the tools image can never disagree.
//
//   node scripts/release/manifest.mjs --tag v1.4.0 --commit <sha> --images images.json --out release.json
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parseRelease } from '../../deploy/tools/release.mjs'
import { parseTag, parseVersion } from './tag.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export const MIGRATIONS_DIR = 'apps/backend/supabase/migrations'
export const MANIFEST_FILES = ['compose.yml', 'compose.ports.yml', 'compose.proxy.yml',
  'database/roles.sql', 'database/pg_hba.conf', 'router/Caddyfile']
export const MANIFEST_IMAGES = ['web', 'api', 'migrate', 'tools', 'db', 'auth', 'rest', 'storage', 'caddy']

export const sha256 = (data) => createHash('sha256').update(data).digest('hex')

export function postgresVersionFromCompose(text) {
  const match = /supabase\/postgres:(\d+(?:\.\d+){3})@sha256:[a-f0-9]{64}/.exec(String(text ?? ''))
  if (!match) throw new Error('deploy/compose.yml has no pinned Supabase Postgres image with a four-part version.')
  return match[1]
}

export function buildManifest({ root = ROOT, tag, commit, images, minimumFrom = '0.0.0' } = {}) {
  const parsed = parseTag(tag)
  if (!parsed) throw new Error(`Release tag ${JSON.stringify(tag)} must look like vX.Y.Z (for example v1.4.0).`)
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error('Commit must be a full 40-character lowercase Git hash.')
  }
  if (!images || typeof images !== 'object' || Array.isArray(images)) {
    throw new Error('Images must be an object with one image reference per image name.')
  }
  const missing = MANIFEST_IMAGES.filter((name) => !Object.hasOwn(images, name))
  if (missing.length) throw new Error(`Missing image reference${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`)
  if (!parseVersion(minimumFrom)) throw new Error(`minimumFrom must look like X.Y.Z (got ${JSON.stringify(minimumFrom)}).`)

  const deployDir = path.join(root, 'deploy')
  const files = {}
  for (const name of MANIFEST_FILES) {
    const file = path.join(deployDir, ...name.split('/'))
    if (!existsSync(file)) throw new Error(`Missing release file deploy/${name}.`)
    files[name] = sha256(readFileSync(file))
  }

  const migrationsDir = path.join(root, ...MIGRATIONS_DIR.split('/'))
  if (!existsSync(migrationsDir)) throw new Error(`Missing migrations directory ${MIGRATIONS_DIR}.`)
  const migrations = {}
  for (const name of readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort()) {
    migrations[name] = sha256(readFileSync(path.join(migrationsDir, name)))
  }
  if (!Object.keys(migrations).length) throw new Error(`No migrations found in ${MIGRATIONS_DIR}.`)

  const postgres = postgresVersionFromCompose(readFileSync(path.join(deployDir, 'compose.yml'), 'utf8'))
  const manifest = {
    format: 1,
    version: parsed.version,
    tag: parsed.tag,
    commit,
    minimumFrom,
    postgres,
    images: Object.fromEntries(MANIFEST_IMAGES.map((name) => [name, images[name]])),
    files,
    migrations,
  }
  try {
    return parseRelease(JSON.stringify(manifest))
  } catch (error) {
    throw new Error(`release.json is not valid: ${error.message}`)
  }
}

export function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

function main() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      root: { type: 'string' },
      tag: { type: 'string' },
      commit: { type: 'string' },
      images: { type: 'string' },
      'minimum-from': { type: 'string', default: '0.0.0' },
      out: { type: 'string' },
    } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  if (!values.tag || !values.commit || !values.images || !values.out) {
    console.error('Usage: node scripts/release/manifest.mjs --tag vX.Y.Z --commit <sha> --images images.json --out release.json')
    process.exit(1)
  }
  try {
    const root = path.resolve(values.root ?? ROOT)
    let images
    try {
      images = JSON.parse(readFileSync(values.images, 'utf8'))
    } catch (error) {
      throw new Error(`Could not read images from ${values.images}: ${error.message}`)
    }
    const manifest = buildManifest({
      root, tag: values.tag, commit: values.commit, images, minimumFrom: values['minimum-from'],
    })
    const out = path.resolve(values.out)
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, serializeManifest(manifest))
    console.log(`Wrote ${values.out}`)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
