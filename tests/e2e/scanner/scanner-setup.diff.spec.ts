import { expect, test } from '@playwright/test'
import { rowsOf } from '../../../apps/client/src/libs/scanner-setup/diff'

const file = (diff: string) => ({ path: 'job.yml', action: 'update' as const, content: '', diff })

test.describe('Setup file diff rows', () => {
  test('skips file headers and numbers each hunk from its new-side range @regression', () => {
    const rows = rowsOf(file('diff --git a/job.yml b/job.yml\nindex 1..2 100644\n--- a/job.yml\n+++ b/job.yml\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail\n@@ -20,2 +20,3 @@ input:\n a\n+b\n c'))
    expect(rows.map((row) => [row.number, row.mark, row.text])).toEqual([
      [1, '', 'keep'], [null, '-', 'old'], [2, '+', 'new'], [3, '', 'tail'],
      [20, '', 'a'], [21, '+', 'b'], [22, '', 'c'],
    ])
  })

  test('a hunk that starts beyond line one keeps its real numbers @regression', () => {
    expect(rowsOf(file('--- a/job.yml\n+++ b/job.yml\n@@ -7 +7 @@\n-x\n+y'))[1]).toEqual({ number: 7, mark: '+', text: 'y' })
  })
})
