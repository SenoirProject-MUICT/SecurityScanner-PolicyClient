import { expect, test } from '@playwright/test'
import { parsePatch, toSplitRows, wordRanges } from '../../../apps/client/src/libs/repositories/diff'

test.describe('Diff parser', () => {
  test('numbers lines across several hunks and strips the prefix @regression', () => {
    const hunks = parsePatch('@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail\n@@ -20,2 +20,3 @@ fn\n a\n+b\n c')
    expect(hunks).toHaveLength(2)
    expect(hunks[0].lines.map((line) => [line.kind, line.oldNumber, line.newNumber, line.text])).toEqual([
      ['context', 1, 1, 'keep'], ['removed', 2, null, 'old'], ['added', null, 2, 'new'], ['context', 3, 3, 'tail'],
    ])
    expect(hunks[1].lines.map((line) => [line.kind, line.oldNumber, line.newNumber])).toEqual([['context', 20, 20], ['added', null, 21], ['context', 21, 22]])
  })

  test('marks the no-newline note as meta without a number @regression', () => {
    const [hunk] = parsePatch('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b')
    expect(hunk.lines[1]).toEqual({ kind: 'meta', oldNumber: null, newNumber: null, text: 'No newline at end of file' })
  })

  test('pairs a run of removed lines with the added lines after it, filling the shorter side with gaps @regression', () => {
    const [hunk] = parsePatch('@@ -1,3 +1,2 @@\n-a\n-b\n-c\n+x\n+y')
    const rows = toSplitRows(hunk)
    expect(rows.map((row) => [row.old?.text ?? null, row.new?.text ?? null])).toEqual([['a', 'x'], ['b', 'y'], ['c', null]])
  })

  test('marks the changed middle of a similar pair and nothing for unrelated lines @regression', () => {
    expect(wordRanges('const limit = 10', 'const limit = 60')).toEqual({ old: [14, 15], new: [14, 15] })
    expect(wordRanges('abc', 'xyzxyzxyz')).toEqual({ old: null, new: null })
    expect(wordRanges('same', 'same')).toEqual({ old: null, new: null })
  })
})
