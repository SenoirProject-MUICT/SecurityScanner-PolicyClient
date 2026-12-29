import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { buildAlarm, checkRelease } from './check-releases.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

test('the alarm payload keeps mentions quiet and links only GitHub', () => {
  const payload = buildAlarm({
    problems: ['v1.4.0: install.sh does not match the template', 'v1.4.0: @everyone not a command'],
    repository: 'SenoirProject-MUICT/SecurityScanner-PolicyClient',
    runUrl: 'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/actions/runs/1',
  })
  assert.equal(payload.allowed_mentions.parse.length, 0)
  assert.match(payload.embeds[0].title, /Release files check failed/)
  assert.ok(payload.embeds[0].description.includes('install.sh'))
  assert.ok(payload.embeds[0].description.includes('@\u200beveryone'))
  assert.ok(payload.embeds[0].fields.some((field) => field.name === 'Run'))

  const safe = buildAlarm({ problems: ['bad'], runUrl: 'https://evil.example/run' })
  assert.ok(!safe.embeds[0].fields.some((field) => field.name === 'Run'))
})

test('an unknown tag is reported as a problem without calling gh', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-check-releases-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'tree'), { recursive: true })
  const problems = checkRelease({ tag: 'v9.9.9', workRoot: ROOT, dir })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /v9\.9\.9: could not read the tag/)
})
