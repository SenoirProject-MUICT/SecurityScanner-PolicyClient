// Posts the result of the release job to Discord. No dependencies, never prints the webhook URL,
// and a failed message never fails the release.
//
// Environment: DISCORD_WEBHOOK_URL, TAG, VERSION, RESULT (success|failure|cancelled), RUN_URL,
// REPOSITORY. Pass --dry-run to print the payload without sending it.
import { pathToFileURL } from 'node:url'

const WEBHOOK = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/
const RUN_URL = /^https:\/\/github\.com\/[\w./?=#&%-]+$/

export function cleanText(value, max = 200) {
  const flat = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function buildReleaseMessage({ tag, version, result = 'success', runUrl = '', repository = '' } = {}) {
  const ok = result === 'success'
  const title = ok ? `✅ Zentra ${cleanText(tag, 60)} released` : `❌ Zentra ${cleanText(tag, 60)} release failed`
  const fields = []
  if (version) fields.push({ name: 'Version', value: `v${cleanText(version, 40)}`, inline: true })
  if (repository) fields.push({ name: 'Repository', value: cleanText(repository, 100), inline: true })
  fields.push({ name: 'Result', value: shapeResult(result), inline: true })
  if (ok) fields.push({ name: 'Next', value: 'Installed servers offer this release within an hour, or at once with Check now.' })
  if (RUN_URL.test(runUrl ?? '')) fields.push({ name: 'Run', value: `[Open run](${runUrl})` })
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title,
      color: ok ? 0x2ecc71 : 0xe74c3c,
      fields,
      ...(RUN_URL.test(runUrl ?? '') ? { url: runUrl } : {}),
      timestamp: new Date().toISOString(),
    }],
  }
}

const shapeResult = (result) => ['success', 'failure', 'cancelled'].includes(result) ? result : 'failure'

export async function sendReleaseMessage({ webhook, payload, fetchImpl = fetch }) {
  if (!webhook) return 'no-webhook'
  if (!WEBHOOK.test(webhook)) return 'bad-webhook'
  try {
    const response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
    return response.ok ? 'sent' : `http-${response.status}`
  } catch {
    return 'failed'
  }
}

async function main() {
  const env = process.env
  const payload = buildReleaseMessage({
    tag: env.TAG, version: env.VERSION, result: env.RESULT, runUrl: env.RUN_URL, repository: env.REPOSITORY,
  })
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify(payload, null, 2))
    return
  }
  const outcome = await sendReleaseMessage({ webhook: env.DISCORD_WEBHOOK_URL, payload })
  if (outcome === 'sent') console.log('Posted the release message to Discord.')
  else if (outcome === 'no-webhook') console.log('DISCORD_WEBHOOK_URL is not set; no Discord message.')
  else console.log(`::warning::Discord message not sent (${outcome}).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
