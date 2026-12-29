// Licence and notice checks for the images Zentra copies and rebuilds. Run in pull requests that
// change deploy/ and in the release prepare job.
//
//   node scripts/release/licenses.mjs [--root .]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { digestReference, pinnedImages } from './compose-images.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const LICENSES_DIR = 'deploy/licenses'
export const NOTICE_FILE = 'NOTICE.txt'

const text = (value) => typeof value === 'string' && value.trim().length > 0

// The copied pinned images as lines of "<image name> <repository>@sha256:<digest>" for `skopeo copy`.
export function copiedSources({ root = ROOT } = {}) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'deploy', 'licenses', 'manifest.json'), 'utf8'))
  if (!manifest || !Array.isArray(manifest.copied)) throw new Error('deploy/licenses/manifest.json has no copied images.')
  return manifest.copied.map((entry) => `${entry.image} ${digestReference(entry.pinned)}`)
}

export function verifyLicenses({ root = ROOT } = {}) {
  const errors = []
  const licensesDir = path.join(root, 'deploy', 'licenses')
  const fail = (message) => { errors.push(message) }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(path.join(licensesDir, 'manifest.json'), 'utf8'))
  } catch (error) {
    return { ok: false, errors: [`Cannot read deploy/licenses/manifest.json: ${error.message}`] }
  }
  if (!manifest || manifest.format !== 1 || !Array.isArray(manifest.copied) || !Array.isArray(manifest.built)) {
    return { ok: false, errors: ['deploy/licenses/manifest.json must have format 1, copied[] and built[] entries.'] }
  }

  const entries = [...manifest.copied, ...manifest.built]
  const declaredFiles = new Set()
  for (const [kind, list] of [['copied', manifest.copied], ['built', manifest.built]]) {
    for (const entry of list) {
      if (!entry || !text(entry.image) || !text(entry.project) || !text(entry.license) || !Array.isArray(entry.files) || !entry.files.length) {
        fail(`deploy/licenses/manifest.json: a ${kind} entry needs image, project, license and files.`)
        continue
      }
      for (const file of entry.files) {
        if (typeof file !== 'string' || file.includes('/') || file.includes('\\') || !file.endsWith('.txt')) {
          fail(`deploy/licenses/manifest.json: ${entry.image} lists an invalid licence file ${JSON.stringify(file)}.`)
          continue
        }
        declaredFiles.add(file)
        const full = path.join(licensesDir, file)
        if (!existsSync(full) || !statSync(full).isFile()) {
          fail(`${file} is missing from deploy/licenses (declared for ${entry.image}).`)
          continue
        }
        if (!readFileSync(full, 'utf8').trim()) fail(`${file} is empty (declared for ${entry.image}).`)
      }
    }
  }

  // Every licence text in deploy/licenses belongs to an entry; NOTICE is checked separately.
  let licenseFiles = []
  try {
    licenseFiles = readdirSync(licensesDir).filter((name) => name.endsWith('.txt') && name !== NOTICE_FILE).sort()
  } catch (error) {
    fail(`Cannot read deploy/licenses: ${error.message}`)
  }
  for (const file of licenseFiles) {
    if (!declaredFiles.has(file)) fail(`${file} is in deploy/licenses but not listed in manifest.json.`)
  }

  // Every pinned third-party image in Compose is a copied image and needs its licence reviewed.
  let composeServices = []
  try {
    composeServices = pinnedImages(readFileSync(path.join(root, 'deploy', 'compose.yml'), 'utf8'))
  } catch (error) {
    fail(`Cannot read deploy/compose.yml: ${error.message}`)
  }
  const pinnedByService = new Map(composeServices.map((image) => [image.service, image.ref]))
  const copiedByService = new Map()
  for (const entry of manifest.copied) {
    if (!entry || !text(entry.image)) continue
    if (!text(entry.composeService)) {
      fail(`Copied image ${entry.image} needs composeService to name its service in deploy/compose.yml.`)
      continue
    }
    copiedByService.set(entry.composeService, entry)
    const actual = pinnedByService.get(entry.composeService)
    if (!actual) {
      fail(`Copied image ${entry.image} names service ${entry.composeService}, which has no pinned image in deploy/compose.yml.`)
    } else if (actual !== entry.pinned) {
      fail(`${entry.image}: pinned reference does not match deploy/compose.yml (manifest ${entry.pinned} vs compose ${actual}). Review its licence and update deploy/licenses/manifest.json.`)
    }
  }
  for (const image of composeServices) {
    if (!copiedByService.has(image.service)) {
      fail(`Copied image service ${image.service} (${image.ref}) is not declared in deploy/licenses/manifest.json.`)
    }
  }

  // Each file we copy into our own image is really copied by that Dockerfile.
  for (const entry of manifest.built) {
    if (!entry || !text(entry.image) || !text(entry.dockerfile) || !Array.isArray(entry.files)) continue
    const dockerfile = path.join(root, ...entry.dockerfile.split('/'))
    if (!existsSync(dockerfile)) {
      fail(`${entry.image}: Dockerfile ${entry.dockerfile} is missing.`)
      continue
    }
    const source = readFileSync(dockerfile, 'utf8')
    for (const file of entry.files) {
      if (!source.includes(`deploy/licenses/${file}`)) {
        fail(`${entry.image}: ${file} is not copied by ${entry.dockerfile}.`)
      }
    }
  }

  // One notice file lists every licence text so the release carries a readable summary.
  const noticePath = path.join(licensesDir, NOTICE_FILE)
  if (!existsSync(noticePath)) {
    fail(`deploy/licenses/${NOTICE_FILE} is missing.`)
  } else {
    const notice = readFileSync(noticePath, 'utf8')
    for (const entry of entries) {
      if (!entry || !Array.isArray(entry.files)) continue
      if (text(entry.project) && !notice.includes(entry.project)) {
        fail(`${NOTICE_FILE} does not name ${entry.project}.`)
      }
      for (const file of entry.files) {
        if (text(file) && !notice.includes(file)) fail(`${file} is not listed in deploy/licenses/${NOTICE_FILE}.`)
      }
    }
  }

  return { ok: errors.length === 0, errors }
}

function main() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      root: { type: 'string' },
      'copied-sources': { type: 'boolean', default: false },
    } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  const root = path.resolve(values.root ?? ROOT)
  if (values['copied-sources']) {
    try {
      for (const line of copiedSources({ root })) console.log(line)
    } catch (error) {
      console.error(`::error::${error.message}`)
      process.exit(1)
    }
    return
  }
  const result = verifyLicenses({ root })
  if (!result.ok) {
    for (const error of result.errors) console.error(`::error::${error}`)
    process.exit(1)
  }
  console.log('Licences OK: all copied and bundled licence and notice files are complete.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
