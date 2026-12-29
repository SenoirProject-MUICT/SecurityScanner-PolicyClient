// Fills version and tools image into deploy/install.sh for a release asset.
//
//   node scripts/release/install-script.mjs --version 1.4.0 --tools <ghcr.io/...@sha256:...> --out install.sh
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parseVersion } from './tag.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const TOOLS_IMAGE = /^ghcr\.io\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+@sha256:[a-f0-9]{64}$/

export function renderInstallScript(template, { version, toolsImage } = {}) {
  if (!parseVersion(version)) {
    throw new Error(`Install script version ${JSON.stringify(version)} must look like X.Y.Z (without the v).`)
  }
  if (typeof toolsImage !== 'string' || !TOOLS_IMAGE.test(toolsImage)) {
    throw new Error('Tools image must be a ghcr.io reference pinned by a sha256 digest.')
  }
  const text = String(template ?? '')
  for (const placeholder of ['@VERSION@', '@TOOLS_IMAGE@']) {
    if (!text.includes(placeholder)) throw new Error(`deploy/install.sh is missing the ${placeholder} placeholder.`)
  }
  const script = text.replaceAll('@VERSION@', version).replaceAll('@TOOLS_IMAGE@', toolsImage)
  if (script.includes('@VERSION@') || script.includes('@TOOLS_IMAGE@')) {
    throw new Error('deploy/install.sh still has unfilled placeholders.')
  }
  return script
}

function main() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      version: { type: 'string' },
      tools: { type: 'string' },
      template: { type: 'string' },
      out: { type: 'string' },
    } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  if (!values.version || !values.tools || !values.out) {
    console.error('Usage: node scripts/release/install-script.mjs --version X.Y.Z --tools <ghcr.io/...@sha256:...> --out install.sh')
    process.exit(1)
  }
  try {
    const templatePath = path.resolve(values.template ?? path.join(ROOT, 'deploy', 'install.sh'))
    const script = renderInstallScript(readFileSync(templatePath, 'utf8'), {
      version: values.version,
      toolsImage: values.tools,
    })
    const out = path.resolve(values.out)
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, script, { mode: 0o755 })
    console.log(`Wrote ${values.out}`)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
