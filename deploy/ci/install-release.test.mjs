import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { folder, release } from '../tools/fixtures.mjs'
import { pinnedImages } from './images.mjs'
import { testFile } from './test-release.mjs'

const ip = '10.1.0.4'
const source = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8')

test('the test release moves only the published ports to the runner address', () => {
  for (const name of Object.keys(release().files)) {
    const before = source(name)
    const after = testFile(name, before, ip)
    let expected = before.replace(/\$\{ZENTRA_\w+_IMAGE:-(zentra-\w+:dev)\}/g, '$1')
    if (name === 'compose.yml') {
      for (const image of pinnedImages(before)) expected = expected.replaceAll(image.ref, image.image)
    }
    if (name !== 'compose.ports.yml') assert.equal(after, expected, name)
  }
  // The sign-in service must still listen inside its own container.
  assert.match(testFile('compose.yml', source('compose.yml'), ip), /GOTRUE_API_HOST: 0\.0\.0\.0\n/)
  const ports = testFile('compose.ports.yml', source('compose.ports.yml'), ip)
  assert.ok(ports.includes(':-10.1.0.4}:80:8080'))
  assert.ok(ports.includes(':-10.1.0.4}:443:8443'))
  assert.ok(!ports.includes('0.0.0.0'))
})

test('the test release starts the pinned images by the local tag the cache keeps', () => {
  const compose = testFile('compose.yml', source('compose.yml'), ip)
  for (const image of pinnedImages(source('compose.yml'))) {
    assert.ok(compose.includes(`    image: ${image.image}\n`), image.service)
  }
  assert.doesNotMatch(compose, /@sha256:/, 'no digest reference for the installed server set')
})

test('container logs shown in CI hold no secret and no setup code', t => {
  const secrets = path.join(folder(t), 'secrets.env')
  writeFileSync(secrets, 'ZENTRA_FORMAT=1\nDB_PASSWORD=aaaa1111\nJWT_SECRET=bbbb2222\nANON_KEY=e30.cc-c.d_d\n')
  const result = spawnSync('bash', ['-c', 'source "$1"; redact_server_secrets "$2"', 'bash',
    new URL('./redact.sh', import.meta.url).pathname, secrets], {
    encoding: 'utf8',
    input: 'ZENTRA_FORMAT=1 postgres://u:aaaa1111@db bbbb2222 e30.cc-c.d_d\nSetup code: ABCD-EFGH-JKMN-PQRS\n',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout,
    'ZENTRA_FORMAT=1 postgres://u:[secret]@db [secret] [secret]\nSetup code: [code]\n')
})
