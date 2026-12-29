import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildReleaseMessage, cleanText, sendReleaseMessage } from './notify.mjs'

test('a release message names the tag and never contains a webhook', () => {
  const success = buildReleaseMessage({ tag: 'v1.4.0', version: '1.4.0', result: 'success', runUrl: 'https://github.com/a/b/actions/runs/1', repository: 'a/b' })
  assert.match(success.embeds[0].title, /v1\.4\.0/)
  assert.match(success.embeds[0].title, /✅/)
  assert.deepEqual(success.allowed_mentions, { parse: [] })
  assert.ok(success.embeds[0].fields.some((field) => field.name === 'Run' && field.value === '[Open run](https://github.com/a/b/actions/runs/1)'))

  const failed = buildReleaseMessage({ tag: 'v1.4.0', result: 'failure' })
  assert.match(failed.embeds[0].title, /❌/)
  // Unrelated links are not turned into Discord markdown links.
  const odd = buildReleaseMessage({ tag: 'v1.4.0', runUrl: 'https://evil.example/x' })
  assert.ok(!odd.embeds[0].fields.some((field) => field.name === 'Run'))
  assert.equal(cleanText('@everyone\nhello', 100), '@everyone hello')
})

test('sending skips a missing or non-Discord webhook without calling fetch', async () => {
  let called = false
  const fetchImpl = async () => { called = true; return { ok: true, status: 204 } }
  assert.equal(await sendReleaseMessage({ webhook: '', payload: {}, fetchImpl }), 'no-webhook')
  assert.equal(await sendReleaseMessage({ webhook: 'https://evil.example/hook', payload: {}, fetchImpl }), 'bad-webhook')
  assert.equal(called, false)

  const ok = await sendReleaseMessage({ webhook: 'https://discord.com/api/webhooks/1/token', payload: {}, fetchImpl })
  assert.equal(ok, 'sent')
  assert.equal(called, true)

  const failed = await sendReleaseMessage({ webhook: 'https://discord.com/api/webhooks/1/token', payload: {}, fetchImpl: async () => ({ ok: false, status: 500 }) })
  assert.equal(failed, 'http-500')
})
