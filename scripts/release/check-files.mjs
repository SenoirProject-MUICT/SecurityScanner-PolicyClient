// Compares the files of a release tag with its signed release.json: migrations exactly, the listed
// files by hash, and the installers with the templates rendered for that release.
import { parseRelease } from '../../deploy/tools/release.mjs'
import { renderInstallScript } from './install-script.mjs'

export function verifyReleaseFiles({ manifest, files = {}, migrations = {}, install, template, windows } = {}) {
  let release
  try {
    release = parseRelease(JSON.stringify(manifest))
  } catch (error) {
    return { ok: false, errors: [`release.json is not valid: ${error.message}`] }
  }
  const errors = []

  for (const name of Object.keys(release.files)) {
    if (!Object.hasOwn(files, name)) errors.push(`File ${name} is missing.`)
    else if (files[name] !== release.files[name]) errors.push(`File ${name} changed: its hash no longer matches release.json.`)
  }
  for (const name of Object.keys(files)) {
    if (!Object.hasOwn(release.files, name)) errors.push(`Extra file ${name} is not in release.json.`)
  }

  for (const name of Object.keys(release.migrations)) {
    if (!Object.hasOwn(migrations, name)) errors.push(`Migration ${name} is missing.`)
    else if (migrations[name] !== release.migrations[name]) errors.push(`Migration ${name} changed: its hash no longer matches release.json.`)
  }
  for (const name of Object.keys(migrations)) {
    if (!Object.hasOwn(release.migrations, name)) errors.push(`Migration ${name} is extra: it is not in release.json.`)
  }

  const installers = [['install.sh', { install, template }]]
  if (windows) installers.push(['install.ps1', windows])
  for (const [name, asset] of installers) {
    try {
      const expected = renderInstallScript(asset.template, { version: release.version, toolsImage: release.images.tools })
      if (typeof asset.install !== 'string' || !asset.install) errors.push(`${name} is missing.`)
      else if (asset.install !== expected) errors.push(`${name} does not match the template for this release.`)
    } catch (error) {
      errors.push(`${name} cannot be checked: ${error.message}`)
    }
  }

  return { ok: errors.length === 0, errors }
}
