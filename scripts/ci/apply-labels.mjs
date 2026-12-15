// Makes the managed labels on a pull request match LABELS (a JSON list from labels.mjs). Other
// labels are never touched. LABELS may come from a fork, so only the names below are accepted.
import { execFileSync } from 'node:child_process'

const MANAGED = {
  'Backend changes': ['1f6feb', 'Changes the API in apps/backend'],
  'Client changes': ['8250df', 'Changes the web client in apps/client'],
  'Full stack': ['bf3989', 'Changes both the client and the backend'],
  'Database changes': ['d93f0b', 'Changes the Supabase schema or migrations'],
  'Test changes': ['2da44e', 'Changes the tests or what they run on'],
  'CI changes': ['6e7781', 'Changes workflows or CI configuration'],
  Documentation: ['0075ca', 'Changes only documentation'],
}

// Set by people to steer CI (see .github/workflows/README.md). They are created here so they can be picked
// from the label list, but never added or removed: only a person decides.
const CONTROL = {
  'ci:full': ['5319e7', 'CI: run every job, even those whose files did not change'],
  'ci:skip-e2e': ['fbca04', 'CI: skip E2E and the test report for this pull request'],
}

const { GITHUB_REPOSITORY: repository, PR, LABELS } = process.env
if (!/^\d+$/.test(PR ?? '')) throw new Error('PR must be a pull request number.')
// GitHub treats label names as the same regardless of case.
const key = (name) => name.toLowerCase()
const wanted = Object.keys(MANAGED).filter((name) => JSON.parse(LABELS || '[]').includes(name))

const api = (args, input) => execFileSync('gh', ['api', ...args, ...(input ? ['--input', '-'] : [])], { encoding: 'utf8', input: input && JSON.stringify(input), stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const lines = (text) => text.split('\n').filter(Boolean)

const existing = new Set(lines(api([`repos/${repository}/labels`, '--paginate', '--jq', '.[].name'])).map(key))
for (const name of [...wanted, ...Object.keys(CONTROL)].filter((item) => !existing.has(key(item)))) {
  const [color, description] = MANAGED[name] ?? CONTROL[name]
  try { api([`repos/${repository}/labels`, '--method', 'POST'], { name, color, description }) } catch (error) {
    // Another run created it first.
    if (!String(error.stdout).includes('already_exists')) throw error
  }
}

const current = lines(api([`repos/${repository}/issues/${PR}/labels`, '--paginate', '--jq', '.[].name']))
const add = wanted.filter((name) => !current.some((item) => key(item) === key(name)))
if (add.length) api([`repos/${repository}/issues/${PR}/labels`, '--method', 'POST'], { labels: add })
const managed = Object.keys(MANAGED).map(key)
const remove = current.filter((name) => managed.includes(key(name)) && !wanted.some((item) => key(item) === key(name)))
for (const name of remove) api([`repos/${repository}/issues/${PR}/labels/${encodeURIComponent(name)}`, '--method', 'DELETE'])
console.log(`Labels: ${wanted.join(', ') || 'none'} (added ${add.length}, removed ${remove.length})`)
