// Version ordering for releases. A new tag must be higher than every finished (not draft, not
// pre-release) release, and only the highest finished version is marked "Latest".
//
//   node scripts/release/order.mjs v1.4.0 --releases releases.json
//   prints previous=<tag or empty> and latest=true|false
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { compareTags, parseTag } from './tag.mjs'

export function normalizeRelease(item) {
  if (!item || typeof item !== 'object') return null
  const tag = item.tag ?? item.tag_name ?? item.tagName
  if (typeof tag !== 'string') return null
  return {
    tag,
    draft: Boolean(item.draft ?? item.isDraft ?? item.is_draft),
    prerelease: Boolean(item.prerelease ?? item.isPrerelease ?? item.is_prerelease),
  }
}

export function finishedReleases(releases = []) {
  const list = Array.isArray(releases) ? releases.flat(Infinity) : []
  const seen = new Set()
  return list
    .map(normalizeRelease)
    .filter((release) => release && !release.draft && !release.prerelease && parseTag(release.tag))
    .filter((release) => {
      if (seen.has(release.tag)) return false
      seen.add(release.tag)
      return true
    })
}

export function previousRelease({ tag, releases = [] } = {}) {
  if (!parseTag(tag)) return null
  return finishedReleases(releases)
    .filter((release) => release.tag !== tag && compareTags(release.tag, tag) < 0)
    .sort((a, b) => compareTags(a.tag, b.tag))
    .at(-1)?.tag ?? null
}

export function checkVersionOrder({ tag, releases = [] } = {}) {
  const parsed = parseTag(tag)
  if (!parsed) {
    return { ok: false, errors: [`${tag} is not a vX.Y.Z tag. Use a tag like v1.4.0.`], previous: null, latest: false }
  }
  const blocking = finishedReleases(releases)
    .filter((release) => release.tag !== tag && compareTags(release.tag, tag) >= 0)
    .sort((a, b) => compareTags(a.tag, b.tag))
  const errors = blocking.map((release) => `${tag} is not higher than the finished release ${release.tag}. Publish a higher version.`)
  return {
    ok: errors.length === 0,
    errors,
    previous: previousRelease({ tag, releases }),
    latest: errors.length === 0,
  }
}

function main() {
  let values, positionals
  try {
    ({ values, positionals } = parseArgs({
      allowPositionals: true,
      options: { releases: { type: 'string' } },
    }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  const tag = positionals[0]
  if (!tag || !values.releases) {
    console.error('Usage: node scripts/release/order.mjs vX.Y.Z --releases releases.json')
    process.exit(1)
  }
  let releases
  try {
    releases = JSON.parse(readFileSync(values.releases, 'utf8'))
  } catch (error) {
    console.error(`::error::Could not read the releases list from ${values.releases}: ${error.message}`)
    process.exit(1)
  }
  const result = checkVersionOrder({ tag, releases })
  if (!result.ok) {
    for (const error of result.errors) console.error(`::error::${error}`)
    process.exit(1)
  }
  console.log(`previous=${result.previous ?? ''}`)
  console.log(`latest=${result.latest}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
