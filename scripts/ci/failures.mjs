// Shared by notify-discord.mjs and failure-issue.mjs: what failed in a run, as safe text.
// Job names, test names, branches and commit messages can come from a pull request or a fork, so
// everything printed goes through clean() first. No dependencies.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

// Removes control characters, defuses @mentions, links and Markdown, and cuts to max characters.
export function clean(text, max = 200) {
  const flat = String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim()
  const safe = flat.replace(/[\\`*_[\]()<>|~#]/g, '\\$&').replace(/@/g, '@\u200b').replace(/:\/\//g, ':\u200b//')
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe
}

// Only links to GitHub itself are kept.
export const githubUrl = (url) => (/^https:\/\/github\.com\/[\w./?=#&%-]+$/.test(url ?? '') ? url : null)

export function failedJobs(jobs) {
  return (jobs ?? []).filter((job) => ['failure', 'timed_out'].includes(job.conclusion)).map((job) => ({ name: job.name, url: githubUrl(job.html_url) }))
}

// Names of failed tests in Playwright's JSON report (report/results.json).
export function failedTests(results) {
  const names = []
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) if (test.status === 'unexpected') names.push(`[${test.projectName}] ${[...titles, spec.title].join(' › ')}`)
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title])
  }
  for (const file of results?.suites ?? []) walk(file, [])
  return names
}

export function readTests(file) {
  if (!file || !existsSync(file)) return []
  try { return failedTests(JSON.parse(readFileSync(file, 'utf8'))) } catch { return [] }
}

const gh = (args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export function fetchJobs({ repo, runId, attempt }) {
  try {
    const lines = gh([`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs`, '--paginate', '--jq', '.jobs[] | {name, conclusion, html_url}'])
    return lines.split('\n').filter(Boolean).map((line) => JSON.parse(line))
  } catch { return [] }
}

// Conclusion of the last finished scheduled run on main before this one ('success', 'failure' or '').
export function previousScheduled({ repo, workflow, runId }) {
  try {
    return gh([`repos/${repo}/actions/workflows/${workflow}/runs`, '-X', 'GET', '-f', 'event=schedule', '-f', 'branch=main', '-f', 'status=completed', '-f', 'per_page=10',
      '--jq', `[.workflow_runs[] | select(.id < ${Number(runId)}) | select(.conclusion == "success" or .conclusion == "failure")][0].conclusion // ""`])
  } catch { return '' }
}

export function runStartedAt({ repo, runId }) {
  try { return gh([`repos/${repo}/actions/runs/${runId}`, '--jq', '.run_started_at']) } catch { return '' }
}
