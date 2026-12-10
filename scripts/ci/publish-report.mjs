// Publishes one run's HTML report under reports/ on gh-pages, then writes the job summary and
// the pull request comment with links into it. The report directory is treated as untrusted data.
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gh, openBranch, repository, run, siteUrl, BRANCH } from './pages.mjs'
import { summarize } from './summarize.mjs'

const MARKER = '<!-- playwright-report -->'
// What a Playwright report attaches. Anything else (an HTML file, say) is not served from our site.
const ATTACHMENTS = new Set(['.png', '.jpg', '.jpeg', '.webm', '.zip', '.md', '.markdown', '.txt', '.json'])

const { REPORT_DIR, PR = '', RUN_ID, RUN_ATTEMPT = '1', GITHUB_STEP_SUMMARY } = process.env
if (!/^\d*$/.test(PR) || !/^\d+$/.test(RUN_ID) || !/^\d+$/.test(RUN_ATTEMPT)) throw new Error('Unexpected pull request or run number.')

const html = path.join(REPORT_DIR, 'html')
const results = path.join(REPORT_DIR, 'results.json')
if (!existsSync(results) || !existsSync(path.join(html, 'index.html'))) {
  console.log('This run produced no report; nothing to publish.')
  process.exit(0)
}

/** Drops symlinks anywhere and unexpected file types among the attachments. */
function sanitize(dir, attachments = false) {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name)
    const stat = lstatSync(file)
    if (stat.isDirectory()) sanitize(file, attachments || (dir === html && name === 'data'))
    else if (!stat.isFile() || (attachments && !ATTACHMENTS.has(path.extname(name).toLowerCase()))) rmSync(file)
  }
}
sanitize(html)

const runName = `run-${RUN_ID}${RUN_ATTEMPT === '1' ? '' : `-${RUN_ATTEMPT}`}`
const target = path.posix.join('reports', PR ? `pr-${PR}` : 'main', runName)
const url = `${siteUrl()}${target}/`

function push() {
  // Only this run's directory is checked out, so publishing stays quick as reports accumulate.
  const { dir, git, exists } = openBranch(['--filter=blob:none', '--no-checkout'])
  if (exists) {
    git('sparse-checkout', 'set', target)
    git('checkout', '--quiet', BRANCH)
  }
  const destination = path.join(dir, target)
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })
  cpSync(html, destination, { recursive: true })
  writeFileSync(path.join(destination, 'run.json'), JSON.stringify({ pr: PR ? Number(PR) : null, createdAt: new Date().toISOString() }))
  // Without this, GitHub Pages runs Jekyll over the report.
  writeFileSync(path.join(dir, '.nojekyll'), '')
  git('add', '--sparse', '.nojekyll', target)
  git('commit', '--quiet', '-m', `report: ${target}`)
  git('push', '--quiet', 'origin', BRANCH)
}

// Another run may push between the clone and the push; start again from the new tip.
for (let attempt = 1; ; attempt++) {
  try { push(); break } catch (error) {
    if (attempt === 5) throw error
    await new Promise((resolve) => setTimeout(resolve, attempt * 3000))
  }
}

/** GitHub Pages deploys a little after the push; wait so that the links work when they are posted. */
async function published() {
  for (let attempt = 0; attempt < 36; attempt++) {
    const response = await fetch(`${url}run.json`, { cache: 'no-store' }).catch(() => null)
    if (response?.ok) return true
    // A repository without Pages enabled never deploys; do not wait out the whole time.
    if (attempt === 2 && gh('api', `repos/${repository}`, '--jq', '.has_pages') !== 'true') return false
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
  return false
}

const live = await published()
const artifact = `https://github.com/${repository}/actions/runs/${RUN_ID}`
const note = live
  ? ''
  : `\n> [!NOTE]\n> The report links above do not answer yet. If they still don't in a few minutes, GitHub Pages is not enabled for the \`${BRANCH}\` branch. The same report is the \`playwright-report\` artifact of [this run](${artifact}).\n`
const body = `${summarize(JSON.parse(readFileSync(results, 'utf8')), url)}${note}\n<sub>[Workflow run](${artifact}) · reports are kept for 14 days</sub>\n`
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, body)

if (PR) {
  const comment = `${MARKER}\n${body}`
  const mine = gh('api', `repos/${repository}/issues/${PR}/comments`, '--paginate', '--jq', `.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("${MARKER}"))) | .id`).split('\n')[0]
  const route = mine ? `repos/${repository}/issues/comments/${mine}` : `repos/${repository}/issues/${PR}/comments`
  run('gh', ['api', '--method', mine ? 'PATCH' : 'POST', route, '--input', '-', '--silent'], { input: JSON.stringify({ body: comment }) })
}
console.log(`Report: ${url}index.html`)
