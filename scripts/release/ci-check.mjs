// The release must be a commit that passed Policy Platform (ci.yml) on a push to main. A manual
// workflow_dispatch on the same commit can produce a passing "CI result" too, so the run's event,
// branch, workflow path and head SHA all have to match, and its CI result job must have succeeded.
//
//   node scripts/release/ci-check.mjs --commit <sha> --runs ci-runs.json [--jobs ci-jobs.json]
//   node scripts/release/ci-check.mjs --commit <sha> --runs ci-runs.json --find-run-id
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const items = (data) => {
  if (!data) return []
  if (Array.isArray(data)) return data.flatMap(items)
  if (Array.isArray(data.workflow_runs)) return data.workflow_runs
  if (Array.isArray(data.jobs)) return data.jobs
  return []
}

export function findPassingPushRun(runs, { commit } = {}) {
  if (typeof commit !== 'string' || !commit) return null
  return items(runs).find((run) => run
    && run.head_sha === commit
    && run.head_branch === 'main'
    && run.event === 'push'
    && run.path === '.github/workflows/ci.yml'
    && run.status === 'completed'
    && run.conclusion === 'success') ?? null
}

export function ciResultPassed(jobs, { runId } = {}) {
  return items(jobs).some((job) => job
    && job.run_id === runId
    && job.name === 'CI result'
    && job.status === 'completed'
    && job.conclusion === 'success')
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`Could not read the ${what} file ${file}: ${error.message}`)
  }
}

function main() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      commit: { type: 'string' },
      runs: { type: 'string' },
      jobs: { type: 'string' },
      'find-run-id': { type: 'boolean', default: false },
    } }))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
  if (!values.commit || !values.runs) {
    console.error('Usage: node scripts/release/ci-check.mjs --commit <sha> --runs ci-runs.json [--jobs ci-jobs.json]')
    process.exit(1)
  }
  try {
    const run = findPassingPushRun(readJson(values.runs, 'runs'), { commit: values.commit })
    if (!run) {
      throw new Error(`No successful Policy Platform (ci.yml) push run on main was found for ${values.commit}. Wait for CI on main to finish; a manual run does not count.`)
    }
    if (values['find-run-id']) {
      console.log(run.id ?? '')
      return
    }
    if (!run.id) throw new Error(`The successful CI run for ${values.commit} has no run id.`)
    if (values.jobs && !ciResultPassed(readJson(values.jobs, 'jobs'), { runId: run.id })) {
      throw new Error(`The CI result job of run ${run.id} did not succeed for ${values.commit}.`)
    }
    console.log(`CI passed on main for ${values.commit}.`)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
