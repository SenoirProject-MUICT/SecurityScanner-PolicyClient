// Removes reports older than 14 days and reports of closed pull requests from gh-pages, and
// replaces the branch with a single commit so that deleted traces do not stay in its history.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { gh, openBranch, repository, BRANCH } from './pages.mjs'

const MAX_AGE_MS = Number(process.env.REPORT_MAX_AGE_DAYS || 14) * 24 * 60 * 60 * 1000

const { dir, git, exists } = openBranch()
if (!exists) {
  console.log(`There is no ${BRANCH} branch yet.`)
  process.exit(0)
}
const tip = git('rev-parse', 'HEAD')
const reports = path.join(dir, 'reports')
let removed = 0

for (const group of existsSync(reports) ? readdirSync(reports) : []) {
  const pr = group.match(/^pr-(\d+)$/)?.[1]
  const closed = pr ? gh('api', `repos/${repository}/pulls/${pr}`, '--jq', '.state') === 'closed' : false
  for (const name of readdirSync(path.join(reports, group))) {
    const report = path.join(reports, group, name)
    let created = 0
    try { created = Date.parse(JSON.parse(readFileSync(path.join(report, 'run.json'), 'utf8')).createdAt) || 0 } catch {}
    if (closed || Date.now() - created > MAX_AGE_MS) {
      rmSync(report, { recursive: true, force: true })
      removed++
    }
  }
  if (!readdirSync(path.join(reports, group)).length) rmSync(path.join(reports, group), { recursive: true })
}

git('add', '--all')
const commit = git('commit-tree', git('write-tree'), '-m', `report: keep the last ${MAX_AGE_MS / 86_400_000} days of open pull requests`)
// Fails, harmlessly, if a report was published since the clone; the next run tidies up.
git('push', '--quiet', `--force-with-lease=${BRANCH}:${tip}`, 'origin', `${commit}:refs/heads/${BRANCH}`)
console.log(`Removed ${removed} report(s).`)
