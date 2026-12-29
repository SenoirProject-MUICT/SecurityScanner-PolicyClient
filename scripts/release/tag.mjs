// Release tag rules. A release tag is exactly vX.Y.Z, with no leading zeros and at most 15 digits
// per number (the same version shape deploy/tools/release.mjs accepts in release.json).
//
//   node scripts/release/tag.mjs v1.4.0    print the version (1.4.0), or fail with a clear message
import { pathToFileURL } from 'node:url'

const NUMBER = '(?:0|[1-9]\\d{0,14})'
export const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}$`)
export const RELEASE_TAG = new RegExp(`^v${NUMBER}\\.${NUMBER}\\.${NUMBER}$`)

export function parseVersion(value) {
  if (typeof value !== 'string' || !VERSION.test(value)) return null
  return value.split('.').map(Number)
}

export function parseTag(tag) {
  if (typeof tag !== 'string' || !RELEASE_TAG.test(tag)) return null
  const version = tag.slice(1)
  return { tag, version, parts: parseVersion(version) }
}

export function formatTag(version) {
  if (!parseVersion(version)) {
    throw new Error(`Version ${JSON.stringify(version)} must look like X.Y.Z (for example 1.4.0).`)
  }
  return `v${version}`
}

export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left) throw new Error(`Version ${JSON.stringify(a)} must look like X.Y.Z.`)
  if (!right) throw new Error(`Version ${JSON.stringify(b)} must look like X.Y.Z.`)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function compareTags(a, b) {
  const left = parseTag(a)
  const right = parseTag(b)
  if (!left) throw new Error(`Tag ${JSON.stringify(a)} must look like vX.Y.Z.`)
  if (!right) throw new Error(`Tag ${JSON.stringify(b)} must look like vX.Y.Z.`)
  return left.parts[0] - right.parts[0] || left.parts[1] - right.parts[1] || left.parts[2] - right.parts[2]
}

function main() {
  const tag = process.argv[2]
  if (!tag) {
    console.error('Usage: node scripts/release/tag.mjs vX.Y.Z')
    process.exit(1)
  }
  const parsed = parseTag(tag)
  if (!parsed) {
    console.error(`::error::${tag} is not a vX.Y.Z release tag (for example v1.4.0).`)
    process.exit(1)
  }
  console.log(parsed.version)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
