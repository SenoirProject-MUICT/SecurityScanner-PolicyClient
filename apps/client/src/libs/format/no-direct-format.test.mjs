import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'

// Every visible date, number and sort order goes through `libs/format`. Other code must not call the
// platform formatters directly, so the English words and the reader's time zone stay in one place.
const SRC = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

const RULES = [
  ['toLocale*', /\btoLocale(?:Date|Time)?String\s*\(/],
  ['Intl', /\bIntl\s*\./],
  ['localeCompare', /\.localeCompare\s*\(/],
  ['dayjs format', /\.format\s*\(/],
  ['dayjs relative', /\.fromNow\s*\(/],
]

// Files that keep a direct call on purpose. Everything else must use `libs/format`.
const ALLOWED = new Map([
  ['libs/dates/index.ts', 'calendar engine: reads the GMT offset name for the audit log details'],
  ['libs/repositories/format.ts', 'keeps dayjs "a day ago" wording; shared relative helpers use different English'],
  ['components/github-sync.tsx', 'keeps dayjs "for 3 days" wording in the no-full-sync notice'],
  ['libs/audit-log/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/disconnected-history/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/notifications/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/overview/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/policies/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/repositories/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/scan-reviews/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/search/mock.ts', 'mock generator: fixture sort order only'],
  ['libs/workspaces/mock.ts', 'mock generator: fixture sort order only'],
  ['pages/scan-trends/mock.ts', 'mock generator: fixture sort order and demo time zone only'],
])

function sourceFiles(directory) {
  const found = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    const relative = path.relative(SRC, full).split(path.sep).join('/')
    if (entry.isDirectory()) {
      if (relative === 'libs/format') continue
      found.push(...sourceFiles(full))
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
      found.push(full)
    }
  }
  return found
}

test('direct date, number and sort formatters stay inside libs/format', () => {
  const violations = []
  for (const file of sourceFiles(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/')
    if (ALLOWED.has(relative)) continue
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, index) => {
      for (const [name, pattern] of RULES) {
        if (pattern.test(line)) violations.push(`${relative}:${index + 1} ${name}: ${line.trim()}`)
      }
    })
  }
  assert.deepEqual(violations, [], `Use the shared helpers in libs/format instead:\n${violations.join('\n')}`)
})

test('every allow-list entry is an existing file', () => {
  for (const relative of ALLOWED.keys()) {
    assert.equal(fs.existsSync(path.join(SRC, relative)), true, `missing allow-list file ${relative}`)
  }
})
