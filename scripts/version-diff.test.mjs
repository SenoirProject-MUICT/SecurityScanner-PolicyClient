// Tests for apps/client/src/libs/policies/version-diff.ts.
// Run with: pnpm test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diffVersionText, versionComparisonState } from '../apps/client/src/libs/policies/version-diff.ts'

test('identical text produces equal rows and no changes', () => {
  const diff = diffVersionText('Review changes before merge.\nRotate secrets quarterly.', 'Review changes before merge.\nRotate secrets quarterly.')
  assert.equal(diff.identical, true)
  assert.deepEqual(diff.stats, { addedLines: 0, removedLines: 0, changedLines: 0, unchangedLines: 2, addedWords: 0, removedWords: 0 })
  assert.deepEqual(diff.rows.map((row) => row.kind), ['equal', 'equal'])
  assert.deepEqual(diff.rows[0], {
    kind: 'equal',
    fromLine: 1,
    toLine: 1,
    segments: [{ kind: 'equal', text: 'Review changes before merge.' }],
  })
})

test('both empty texts are identical with no rows', () => {
  const diff = diffVersionText('', '')
  assert.equal(diff.identical, true)
  assert.deepEqual(diff.rows, [])
  assert.deepEqual(diff.stats, { addedLines: 0, removedLines: 0, changedLines: 0, unchangedLines: 0, addedWords: 0, removedWords: 0 })
})

test('an added line is marked added and numbered only against the newer text', () => {
  const diff = diffVersionText('Review changes before merge.', 'Review changes before merge.\nUse a password manager.')
  assert.equal(diff.identical, false)
  assert.deepEqual(diff.rows.map((row) => row.kind), ['equal', 'added'])
  assert.deepEqual(diff.rows[1], {
    kind: 'added',
    fromLine: null,
    toLine: 2,
    segments: [{ kind: 'added', text: 'Use a password manager.' }],
  })
  assert.equal(diff.stats.addedLines, 1)
  assert.equal(diff.stats.removedLines, 0)
  assert.equal(diff.stats.addedWords, 4)
  assert.equal(diff.stats.unchangedLines, 1)
})

test('a removed line is marked removed and numbered only against the older text', () => {
  const diff = diffVersionText('Review changes before merge.\nShare passwords in chat.', 'Review changes before merge.')
  assert.deepEqual(diff.rows.map((row) => row.kind), ['equal', 'removed'])
  assert.deepEqual(diff.rows[1], {
    kind: 'removed',
    fromLine: 2,
    toLine: null,
    segments: [{ kind: 'removed', text: 'Share passwords in chat.' }],
  })
  assert.equal(diff.stats.removedLines, 1)
  assert.equal(diff.stats.addedLines, 0)
  assert.equal(diff.stats.removedWords, 4)
})

test('an empty older text makes every newer line added', () => {
  const diff = diffVersionText('', 'First rule.\nSecond rule.')
  assert.equal(diff.identical, false)
  assert.deepEqual(diff.rows.map((row) => row.kind), ['added', 'added'])
  assert.deepEqual(diff.rows.map((row) => row.toLine), [1, 2])
  assert.deepEqual(diff.rows.map((row) => row.fromLine), [null, null])
})

test('a changed line pairs into one row with word-level removed and added segments', () => {
  const diff = diffVersionText(
    'Passwords must be 14 characters or more.',
    'Passwords must be 12 characters or more.',
  )
  assert.equal(diff.identical, false)
  assert.equal(diff.rows.length, 1)
  const [row] = diff.rows
  assert.equal(row.kind, 'changed')
  assert.equal(row.fromLine, 1)
  assert.equal(row.toLine, 1)
  const changed = row.segments.filter((segment) => segment.kind !== 'equal')
  assert.deepEqual(changed, [
    { kind: 'removed', text: '14 ' },
    { kind: 'added', text: '12 ' },
  ])
  const older = row.segments.filter((segment) => segment.kind !== 'added').map((segment) => segment.text).join('')
  const newer = row.segments.filter((segment) => segment.kind !== 'removed').map((segment) => segment.text).join('')
  assert.equal(older, 'Passwords must be 14 characters or more.')
  assert.equal(newer, 'Passwords must be 12 characters or more.')
  assert.equal(diff.stats.changedLines, 1)
  assert.equal(diff.stats.removedWords, 1)
  assert.equal(diff.stats.addedWords, 1)
})

test('changed segments rebuild the newer text from equal and added, and the older from equal and removed', () => {
  const diff = diffVersionText('Use a password manager.', 'Use an approved password manager.')
  const [row] = diff.rows
  assert.equal(row.kind, 'changed')
  const added = row.segments.filter((segment) => segment.kind === 'added').map((segment) => segment.text).join('').trim()
  const removed = row.segments.filter((segment) => segment.kind === 'removed').map((segment) => segment.text).join('').trim()
  assert.equal(removed, 'a')
  assert.equal(added, 'an approved')
  const newer = row.segments.filter((segment) => segment.kind !== 'removed').map((segment) => segment.text).join('')
  const older = row.segments.filter((segment) => segment.kind !== 'added').map((segment) => segment.text).join('')
  assert.equal(newer, 'Use an approved password manager.')
  assert.equal(older, 'Use a password manager.')
})

test('uneven changed hunks pair lines, then leave the extra added line as added', () => {
  const diff = diffVersionText('Use MFA for admin accounts.', 'Use MFA for every admin account.\nReview admin access monthly.')
  assert.deepEqual(diff.rows.map((row) => row.kind), ['changed', 'added'])
  assert.equal(diff.rows[0].fromLine, 1)
  assert.equal(diff.rows[0].toLine, 1)
  assert.equal(diff.rows[1].toLine, 2)
  assert.equal(diff.stats.changedLines, 1)
  assert.equal(diff.stats.addedLines, 1)
})

test('long unchanged runs fold while short runs stay visible', () => {
  const unchanged = Array.from({ length: 12 }, (_, index) => `Unchanged line ${index + 1}.`)
  const diff = diffVersionText(unchanged.join('\n'), [...unchanged, 'New final line.'].join('\n'))
  assert.deepEqual(
    diff.rows.map((row) => row.kind),
    ['equal', 'equal', 'fold', 'equal', 'equal', 'added'],
  )
  const fold = diff.rows[2]
  assert.equal(fold.count, 8)
  assert.equal(fold.lines.length, 8)
  assert.equal(fold.lines[0].fromLine, 3)
  assert.equal(fold.lines.at(-1).fromLine, 10)
  assert.equal(diff.stats.unchangedLines, 12)

  const short = diffVersionText('One.\nTwo.\nThree.\nFour.\nFive.\nSix.', 'One.\nTwo.\nThree.\nFour.\nFive.\nSix.\nSeven.')
  assert.deepEqual(short.rows.map((row) => row.kind), ['equal', 'equal', 'equal', 'equal', 'equal', 'equal', 'added'])

  const unfolded = diffVersionText(unchanged.join('\n'), [...unchanged, 'New final line.'].join('\n'), { foldThreshold: 50 })
  assert.equal(unfolded.rows.some((row) => row.kind === 'fold'), false)
})

test('fold options control the threshold and kept context lines', () => {
  const unchanged = Array.from({ length: 10 }, (_, index) => `Rule ${index + 1}.`)
  const diff = diffVersionText(unchanged.join('\n'), [...unchanged, 'Rule 11.'].join('\n'), { foldThreshold: 4, contextLines: 1 })
  assert.deepEqual(diff.rows.map((row) => row.kind), ['equal', 'fold', 'equal', 'added'])
  const fold = diff.rows[1]
  assert.equal(fold.count, 8)
  assert.equal(fold.lines[0].fromLine, 2)
  assert.equal(fold.lines.at(-1).fromLine, 9)
})

test('windows line endings compare equal to unix line endings and trailing newlines are ignored', () => {
  const diff = diffVersionText('First.\r\nSecond.\r\n', 'First.\nSecond.')
  assert.equal(diff.identical, true)
  assert.equal(diff.rows.length, 2)
})

const version = (number, description, createdAt = '2026-12-19T09:00:00.000Z') => ({ version: number, description, createdAt })

test('version pair state reports first-version when only one version exists', () => {
  const only = version(1, 'Review changes.')
  assert.equal(versionComparisonState([only], only, only), 'first-version')
})

test('version pair state reports no-text when both descriptions are blank', () => {
  const older = version(1, '   \n ')
  const newer = version(2, '')
  assert.equal(versionComparisonState([older, newer], older, newer), 'no-text')
})

test('version pair state reports missing-legacy-text only for a legacy snapshot with no recorded text', () => {
  const legacy = version(1, '', null)
  const newer = version(2, 'Review changes before merge.')
  assert.equal(versionComparisonState([legacy, newer], legacy, newer), 'missing-legacy-text')
})

test('a new version saved blank is compared normally, marking the removed text', () => {
  const older = version(1, 'Review changes before merge.')
  const blankNewer = version(2, '', '2026-12-20T09:00:00.000Z')
  assert.equal(versionComparisonState([older, blankNewer], older, blankNewer), 'ready')
})

test('version pair state reports identical-text across line-ending and trailing newline differences', () => {
  const older = version(1, 'First rule.\r\nSecond rule.\r\n')
  const newer = version(2, 'First rule.\nSecond rule.')
  assert.equal(versionComparisonState([older, newer], older, newer), 'identical-text')
})

test('version pair state reports ready when the text differs', () => {
  const older = version(1, 'First rule.')
  const newer = version(2, 'First rule.\nSecond rule.')
  assert.equal(versionComparisonState([older, newer], older, newer), 'ready')
})

