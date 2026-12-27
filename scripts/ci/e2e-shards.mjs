// Splits the Playwright spec files into CI shards of about equal run time, like the backend's
// tests/support/shards.py. Playwright's own --shard splits by test count, which left one shard with
// several times the work of another.
//
//   node scripts/ci/e2e-shards.mjs <mock|stack> <i>/<count>   prints that shard's spec files
//   node scripts/ci/e2e-shards.mjs refresh <report.jsonl...>  rewrites e2e-seconds.json
//
// The files are found on disk, so a new one needs no entry anywhere. e2e-seconds.json only steers the
// balance: a file without an entry counts as an average one. Refresh it when the shards drift apart,
// with the report.jsonl of every blob-report-* artifact of one full CI run.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const SHARDS = { mock: 3, stack: 3 }

const root = fileURLToPath(new URL('../../', import.meta.url))
const table = new URL('./e2e-seconds.json', import.meta.url)

// Playwright's default testMatch, under the config's testDir.
export function specFiles() {
  return readdirSync(`${root}tests/e2e`, { recursive: true })
    .filter(name => /\.(spec|test)\.[cm]?[jt]sx?$/.test(name))
    .map(name => `tests/e2e/${name.split(sep).join('/')}`)
    .filter(file => !file.startsWith('tests/e2e/company-install/'))
    .sort()
}

// Longest file first, each into the shard with the least time so far.
export function split(files, count, seconds) {
  const known = Object.values(seconds)
  const average = known.reduce((sum, value) => sum + value, 0) / known.length
  const weight = file => seconds[file] ?? average
  const shards = Array.from({ length: count }, () => ({ files: [], total: 0 }))
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    const lightest = shards.reduce((best, shard) => (shard.total < best.total ? shard : best))
    lightest.files.push(file)
    lightest.total += weight(file)
  }
  return shards.map(shard => shard.files.sort())
}

// Seconds per file of each suite. The stack suite runs its desktop and phone projects side by side
// with one worker each, so only the desktop time, the longer one, counts. Mock workers share both.
function measure(reports) {
  const totals = { mock: {}, stack: {} }
  for (const report of reports) {
    const tests = new Map()
    for (const line of readFileSync(report, 'utf8').split('\n').filter(Boolean)) {
      const { method, params } = JSON.parse(line)
      if (method === 'onProject') {
        const { name, suites } = params.project
        const walk = (suite, file) => {
          for (const entry of suite.entries ?? []) {
            if (entry.testId) tests.set(entry.testId, { project: name, file })
            else walk(entry, entry.location?.file ?? file)
          }
        }
        for (const suite of suites) walk(suite, suite.location?.file)
      } else if (method === 'onTestEnd') {
        const { project, file } = tests.get(params.test.testId)
        const suite = { mock: 'mock', 'mock-mobile': 'mock', stack: 'stack', 'stack-mobile': 'stack' }[project]
        if (!suite) continue
        // The report's paths are relative to testDir.
        const path = `tests/e2e/${file}`
        const counted = project === 'stack-mobile' ? 0 : params.result.duration / 1000
        totals[suite][path] = (totals[suite][path] ?? 0) + counted
      }
    }
  }
  const sorted = files => Object.fromEntries(Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b)).map(([file, value]) => [file, Math.round(value)]))
  return { mock: sorted(totals.mock), stack: sorted(totals.stack) }
}

function main([command, ...args]) {
  if (command === 'refresh') {
    if (!args.length) throw new Error('Give the report.jsonl files of one full run')
    const reports = args.map(path => relative(process.cwd(), path))
    writeFileSync(table, `${JSON.stringify(measure(reports), null, 2)}\n`)
    return
  }
  const [number, count] = (args[0] ?? '').split('/').map(Number)
  if (!(command in SHARDS) || count !== SHARDS[command] || !(number >= 1 && number <= count)) {
    throw new Error(`Usage: e2e-shards.mjs <${Object.keys(SHARDS).join('|')}> <i>/<count>, got ${command} ${args[0]}`)
  }
  const seconds = JSON.parse(readFileSync(table, 'utf8'))[command]
  const files = split(specFiles(), count, seconds)[number - 1]
  if (!files.length) throw new Error(`Shard ${args[0]} is empty`)
  console.log(files.join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
