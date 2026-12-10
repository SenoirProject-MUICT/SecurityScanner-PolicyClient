// Turns Playwright's JSON report into the Markdown shown in the job summary and the pull
// request comment. With a report URL, each failed or flaky test links to its own page in it.
// Usage: node scripts/ci/summarize.mjs <results.json> [reportUrl]
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MAX_LISTED = 40

// Test names can come from a fork's pull request, so they must not become links, mentions or HTML.
const plain = (text) => String(text).replace(/\u001b\[[0-9;]*m/g, '').replace(/[\r\n]+/g, ' ').slice(0, 200)
  .replace(/[\\`*_[\]()<>|~]/g, '\\$&').replace(/@/g, '@\u200b').replace(/:\/\//g, ':\u200b//')

const duration = (ms) => (ms < 90_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`)

function* specs(suite, titles) {
  for (const spec of suite.specs ?? []) yield { spec, titles }
  for (const child of suite.suites ?? []) yield* specs(child, [...titles, child.title])
}

export function summarize(results, reportUrl) {
  const failed = []
  const flaky = []
  const all = []
  for (const file of results.suites ?? []) {
    for (const { spec, titles } of specs(file, [])) {
      for (const test of spec.tests) {
        const name = `[${test.projectName}] ${[...titles, spec.title].join(' › ')}`
        const ms = test.results.reduce((total, result) => total + result.duration, 0)
        const entry = { name, ms, id: spec.id, where: `${spec.file}:${spec.line}` }
        all.push(entry)
        if (test.status === 'unexpected') failed.push(entry)
        if (test.status === 'flaky') flaky.push(entry)
      }
    }
  }

  const { expected = 0, unexpected = 0, flaky: flakyCount = 0, skipped = 0, duration: wall = 0 } = results.stats ?? {}
  const errors = results.errors ?? []
  const ok = !unexpected && !errors.length
  const link = (entry) => {
    const id = /^[\w-]+$/.test(entry.id ?? '') ? entry.id : null
    return reportUrl && id ? `[${plain(entry.name)}](${reportUrl}index.html#?testId=${id})` : plain(entry.name)
  }
  const list = (entries) => [
    ...entries.slice(0, MAX_LISTED).map((entry) => `- ${link(entry)} — ${plain(entry.where)}`),
    ...(entries.length > MAX_LISTED ? [`- …and ${entries.length - MAX_LISTED} more in the report`] : []),
  ]

  const lines = [
    `## ${ok ? '✅ Playwright tests passed' : '❌ Playwright tests failed'}`,
    '',
    '| Passed | Failed | Flaky | Skipped | Duration |',
    '| ---: | ---: | ---: | ---: | ---: |',
    `| ${expected} | ${unexpected} | ${flakyCount} | ${skipped} | ${duration(wall)} |`,
    '',
  ]
  if (reportUrl) lines.push(`**[Open the full report](${reportUrl}index.html)** (screenshots, videos and traces)`, '')
  if (errors.length) lines.push('### Errors outside tests', '', ...errors.slice(0, 5).map((error) => `- ${plain(error.message ?? error)}`), '')
  if (failed.length) lines.push('### Failed', '', ...list(failed), '')
  if (flaky.length) lines.push('### Flaky (failed, then passed on retry)', '', ...list(flaky), '')
  const slowest = [...all].sort((a, b) => b.ms - a.ms).slice(0, 10)
  lines.push('<details><summary>Slowest tests</summary>', '', ...slowest.map((entry) => `- ${duration(entry.ms)} — ${link(entry)}`), '', '</details>', '')
  return lines.join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(summarize(JSON.parse(readFileSync(process.argv[2], 'utf8')), process.argv[3]))
}
