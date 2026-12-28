// Make a disposable release from the images stack.sh built. Only the test image
// contains this release, its local download source and its verifier.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { release } from '../tools/fixtures.mjs'

const dir = process.argv[2]
const fixture = release()
const hash = data => createHash('sha256').update(data).digest('hex')
for (const name of Object.keys(fixture.files)) {
  const data = fs.readFileSync('deploy/' + name, 'utf8')
    .replace(/\$\{ZENTRA_\w+_IMAGE:-(zentra-\w+:dev)\}/g, '$1')
    .replaceAll('0.0.0.0', process.env.INSTALL_IP)
  fs.writeFileSync(dir + '/' + name.split('/').at(-1), data)
  fixture.files[name] = hash(data)
}
const manifest = JSON.stringify(fixture)
fs.writeFileSync(dir + '/release.json', manifest)
fs.writeFileSync(dir + '/release.json.sigstore.json', '{}')
fs.writeFileSync(dir + '/cosign', `#!/bin/sh
for blob do :; done
echo "${hash(manifest)}  $blob" | sha256sum -c -
`, { mode: 0o755 })
fs.writeFileSync(dir + '/download.mjs', `
import fs from 'node:fs'
import { channel } from 'node:diagnostics_channel'
channel('zentra.compose').subscribe(text => console.error(text))
globalThis.fetch = async url => ({
  url, ok: true, body: fs.createReadStream('/test/' + new URL(url).pathname.split('/').at(-1)),
})
`)
for (const name of ['install.sh', 'zentra']) {
  const script = fs.readFileSync('deploy/' + name, 'utf8')
    .replace('"$tools" install.mjs', 'zentra-tools:test --import /test/download.mjs install.mjs')
    .replace('docker image inspect "$tools"', 'docker image inspect zentra-tools:test')
    .replace('@VERSION@', fixture.version).replace('@TOOLS_IMAGE@', fixture.images.tools)
    // The runner reserves loopback ports. The test release binds only the main IP.
    .replace("ss -Hlt '", 'ss -Hlt src "$ip" \'')
  fs.writeFileSync(dir + '/' + name, script)
}
