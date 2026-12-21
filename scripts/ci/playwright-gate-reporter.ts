import { writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import type { FullConfig, FullResult, Reporter, Suite } from '@playwright/test/reporter'

export default class GateReporter implements Reporter {
  private suite?: Suite
  private rootDir = ''
  private errors = 0

  onBegin(config: FullConfig, suite: Suite) {
    this.suite = suite
    this.rootDir = config.rootDir
  }

  onError() {
    this.errors++
  }

  onEnd({ status }: FullResult) {
    const tests = this.suite?.allTests().map(test => {
      const project = test.parent.project()?.name
      const file = relative(this.rootDir, test.location.file)
      const last = test.results.at(-1)
      const outcome = test.outcome()
      const incomplete = !last || last.status === 'interrupted'
        || (outcome === 'skipped' && test.expectedStatus !== 'skipped')
      // Playwright associates some runner failures with a test instead of calling onError.
      const runnerFailure = test.results.some(result => result.errors.some(error =>
        /^(?:Error: )?(?:worker process exited unexpectedly|Test not found in the worker process)|Executable doesn't exist at|Host system is missing dependencies/.test(error.message ?? ''),
      ))
      return {
        title: test.title,
        qualified: `[${project}] ${file} › ${test.titlePath().slice(3).join(' › ')}`,
        outcome: incomplete || runnerFailure ? 'incomplete' : outcome,
        infrastructure: project === 'stack-setup' || project === 'stack-teardown',
      }
    })
    writeFileSync(process.env.PLAYWRIGHT_GATE_REPORT!, JSON.stringify({ status, errors: this.errors, tests }))
  }
}
