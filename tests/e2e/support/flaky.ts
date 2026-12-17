/** Anything with Playwright's `test.fixme(condition, description)`: the project `test` from ./fixtures, or the base one. */
type Fixme = { fixme(condition: boolean, description: string): void }

/**
 * Skips a flaky test that has a GitHub issue (label `flaky-test`). It shows as "fixme" in reports and its
 * reason reads "flaky #<issue>: <reason>"; CI (scripts/ci/check-skips.mjs) fails on a skip without a number.
 * Call it at the top of a test to skip that test, or inside `test.describe` or at file level to skip them all.
 */
export function skipFlaky(test: Fixme, issue: `#${number}`, reason: string) {
  if (!/^#\d+$/.test(issue)) throw new Error(`skipFlaky needs an issue number like '#123', got '${issue}'.`)
  if (!reason.trim()) throw new Error('skipFlaky needs a reason.')
  test.fixme(true, `flaky ${issue}: ${reason.trim()}`)
}
