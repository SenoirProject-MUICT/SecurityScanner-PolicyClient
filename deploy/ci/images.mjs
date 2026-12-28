// The pinned third-party images of deploy/compose.yml, read from that file only. stack.sh uses them
// to pull, keep and restore the images; ci-packaging.yml uses the key so the cache follows the pins.
//
// CLI:
//   node deploy/ci/images.mjs list              one pinned reference per line
//   node deploy/ci/images.mjs key               the cache key for those references
//   node deploy/ci/images.mjs restore-keys      the restore keys, one per line
//   node deploy/ci/images.mjs override <file>   write the compose override that uses the local tags
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'

export const COMPOSE = new URL('../compose.yml', import.meta.url)

// An image pinned by version and digest: name:tag@sha256:<64 hex>. Our own images are built here.
const PINNED = /^(.+):([^:@]+)@sha256:[0-9a-f]{64}$/

export function pinnedImages(text) {
  const compose = parse(text, { merge: true })
  return Object.entries(compose.services).flatMap(([service, config]) => {
    const match = PINNED.exec(config?.image ?? '')
    if (!match) return []
    return [{ service, ref: config.image, image: `${match[1]}:${match[2]}` }]
  })
}

const hashOf = images => createHash('sha256').update(images.map((image) => image.ref).join('\n') + '\n').digest('hex')

// A bad saved copy is dropped by changing the version; otherwise the key changes only when a pinned
// reference changes (version or digest), never with the date.
export const CACHE_VERSION = 'v1'
export function cacheKey(images) {
  return `server-images-${CACHE_VERSION}-${hashOf(images)}`
}

// The same version's prefix first, then the unversioned key of a copy saved before the version
// prefix was added, so that copy seeds the new key once (stack.sh checks its image IDs like any hit).
export function restoreKeys(images) {
  return [`server-images-${CACHE_VERSION}-`, `server-images-${hashOf(images)}`]
}

// Docker's classic image store loses the registry digest on load, so compose cannot match the pinned
// reference. The loaded images keep their local tag, and this override points the same services at it.
export function overrideYaml(images) {
  const lines = ['# From deploy/compose.yml; the pinned images restored from the cache.']
  lines.push('services:')
  for (const image of images) lines.push(`  ${image.service}:`, `    image: ${image.image}`)
  return lines.join('\n') + '\n'
}

const read = () => pinnedImages(readFileSync(COMPOSE, 'utf8'))

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, target] = process.argv.slice(2)
  const images = read()
  if (command === 'list') console.log(images.map((image) => image.ref).join('\n'))
  else if (command === 'key') console.log(cacheKey(images))
  else if (command === 'restore-keys') console.log(restoreKeys(images).join('\n'))
  else if (command === 'override' && target) writeFileSync(target, overrideYaml(images))
  else {
    console.error('usage: images.mjs list | key | restore-keys | override <file>')
    process.exit(1)
  }
}
