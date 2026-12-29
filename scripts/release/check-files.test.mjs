import assert from 'node:assert/strict'
import { test } from 'node:test'
import { release } from '../../deploy/tools/fixtures.mjs'
import { renderInstallScript } from './install-script.mjs'
import { verifyReleaseFiles } from './check-files.mjs'

const template = "version='@VERSION@'\ntools='@TOOLS_IMAGE@'\n"

function valid() {
  const manifest = release()
  const install = renderInstallScript(template, { version: manifest.version, toolsImage: manifest.images.tools })
  return {
    manifest,
    files: { ...manifest.files },
    migrations: { ...manifest.migrations },
    template,
    install,
  }
}
const errors = (input) => verifyReleaseFiles(input).errors.join('\n')

test('a matching release tree has no errors', () => {
  const result = verifyReleaseFiles(valid())
  assert.deepEqual(result, { ok: true, errors: [] })
})

test('changed, missing or extra files are reported', () => {
  const changed = valid()
  changed.files.compose = 'wrong' // extra file not in manifest.files
  assert.match(errors(changed), /extra file|compose/i)

  const missing = valid()
  delete missing.files['compose.yml']
  assert.match(errors(missing), /compose\.yml.*missing/i)

  const edited = valid()
  edited.files['compose.yml'] = 'b'.repeat(64)
  assert.match(errors(edited), /compose\.yml.*changed/i)
})

test('migration files must match the signed list exactly', () => {
  const missing = valid()
  delete missing.migrations['20260101000000_first.sql']
  assert.match(errors(missing), /20260101000000_first\.sql.*missing/i)

  const extra = valid()
  extra.migrations['20260102000000_extra.sql'] = 'c'.repeat(64)
  assert.match(errors(extra), /20260102000000_extra\.sql.*extra/i)

  const changed = valid()
  changed.migrations['20260101000000_first.sql'] = 'd'.repeat(64)
  assert.match(errors(changed), /20260101000000_first\.sql.*changed/i)
})

test('the attached install.sh must be the rendered template for that release', () => {
  const wrong = valid()
  wrong.install = wrong.install.replace("version='1.4.0'", "version='1.4.1'")
  assert.match(errors(wrong), /install\.sh/)

  const missing = valid()
  missing.install = ''
  assert.match(errors(missing), /install\.sh/)
})

test('an invalid manifest is refused', () => {
  const broken = valid()
  broken.manifest = { ...broken.manifest, tag: 'v1.4.1' }
  assert.match(errors(broken), /tag|bad-release/i)
})
