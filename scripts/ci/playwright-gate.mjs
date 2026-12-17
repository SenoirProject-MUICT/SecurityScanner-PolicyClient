import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const outcomes = new Set(['expected', 'unexpected', 'flaky', 'skipped'])

export function collectFailures(reports) {
  return reports.flatMap(report => {
    const valid = report?.errors === 0 && Array.isArray(report.tests) && report.tests.length > 0
      && report.tests.every(test => test && outcomes.has(test.outcome)
        && typeof test.title === 'string' && typeof test.qualified === 'string'
        && (!test.infrastructure || test.outcome === 'expected'))
    const failures = valid ? report.tests.filter(test => test.outcome === 'unexpected') : []
    if (!valid || report.status !== (failures.length ? 'failed' : 'passed')) {
      throw new Error('Incomplete or infrastructure failure in Playwright report')
    }
    return failures
  })
}

export function matchFailures(reports, issues) {
  const failures = collectFailures(reports)
  const counts = new Map()
  for (const { title, qualified } of reports.flatMap(report => report.tests)) {
    for (const name of new Set([title, qualified])) {
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return failures.map(test => {
    const names = [test.title, test.qualified].filter(name => counts.get(name) === 1)
    const matches = issues.filter(issue => names.includes(issue.title))
    return { test, names, issue: matches.length === 1 ? matches[0] : undefined }
  })
}

function readReports() {
  const reports = []
  for (const [suite, enabled, count] of [
    ['mock', process.env.E2E_MOCK, 2],
    ['stack', process.env.E2E_STACK, 3],
  ]) {
    if (enabled !== 'true') continue
    for (let index = 0; index < count; index++) {
      const shard = `${suite}-${index}`
      const dir = `gate-reports/playwright-gate-${shard}`
      try {
        const report = JSON.parse(readFileSync(`${dir}/results.json`, 'utf8'))
        const exit = readFileSync(`${dir}/exit-code`, 'utf8').trim()
        const failures = collectFailures([report])
        if (exit !== (failures.length ? '1' : '0')) throw new Error('Inconsistent Playwright exit status')
        reports.push(report)
      } catch (error) {
        throw new Error(`Missing, incomplete or infrastructure failure in shard ${shard}`, { cause: error })
      }
    }
  }
  if (!reports.length) throw new Error('No enabled Playwright shards')
  return reports
}

function main() {
  const reports = readReports()
  const failures = collectFailures(reports)
  if (process.argv[2] === 'inspect') {
    appendFileSync(process.env.GITHUB_OUTPUT, `lookup=${failures.length > 0}\n`)
    // Print names before lookup so they are available even if the API fails.
    for (const { test, names } of matchFailures(reports, [])) {
      console.log('Failed test:', JSON.stringify(test.qualified))
      for (const name of names) console.log('Exact issue title:', JSON.stringify(name))
      if (!names.length) console.log('No unique issue title for this test.')
    }
    return
  }
  const issues = failures.length ? JSON.parse(readFileSync('flaky-issues.json', 'utf8'))
    .flat().filter(issue => !issue.pull_request && Number.isSafeInteger(issue.number) && issue.number > 0) : []
  for (const { test, issue } of matchFailures(reports, issues)) {
    const link = issue ? `https://github.com/${process.env.GITHUB_REPOSITORY}/issues/${issue.number}` : 'no unique matching issue'
    console.log(JSON.stringify(test.qualified), link)
    if (!issue) process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Test titles are PR-controlled, including text that resembles Actions workflow commands.
  const token = process.env.GITHUB_ACTIONS === 'true' ? randomUUID() : undefined
  if (token) console.log(`::stop-commands::${token}`)
  try {
    main()
  } finally {
    if (token) console.log(`::${token}::`)
  }
}
