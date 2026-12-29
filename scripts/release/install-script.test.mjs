import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { renderInstallScript } from './install-script.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const cli = fileURLToPath(new URL('./install-script.mjs', import.meta.url))
const template = readFileSync(path.join(ROOT, 'deploy/install.sh'), 'utf8')
const toolsImage = `ghcr.io/example/zentra-tools@sha256:${'a'.repeat(64)}`

test('renderInstallScript fills the version and tools image', () => {
  const script = renderInstallScript(template, { version: '1.4.0', toolsImage })
  assert.doesNotMatch(script, /@VERSION@|@TOOLS_IMAGE@/)
  assert.match(script, /^#!\/bin\/sh\n/)
  assert.ok(script.includes("version='1.4.0'"))
  assert.ok(script.includes(`tools='${toolsImage}'`))
})

test('renderInstallScript refuses invalid values or a template without placeholders', () => {
  assert.throws(() => renderInstallScript(template, { version: 'v1.4.0', toolsImage }), /version/i)
  assert.throws(() => renderInstallScript(template, { version: '1.4', toolsImage }), /version/i)
  assert.throws(() => renderInstallScript(template, { version: '1.4.0', toolsImage: 'ghcr.io/example/zentra-tools:1.4.0' }), /tools image/i)
  assert.throws(() => renderInstallScript('#!/bin/sh\necho hi\n', { version: '1.4.0', toolsImage }), /@VERSION@/)
})

test('the install script command writes the rendered script', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-install-script-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = path.join(dir, 'install.sh')
  const result = spawnSync(process.execPath, [cli, '--version', '1.4.0', '--tools', toolsImage, '--out', out], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const script = readFileSync(out, 'utf8')
  assert.ok(script.includes("version='1.4.0'"))
  assert.ok(script.includes(`tools='${toolsImage}'`))
})
