import { expect, test } from '../support/fixtures'
import { skipFlaky } from '../support/flaky'

// skipFlaky only forwards to test.fixme, so a stand-in records the call.
const recorder = () => {
  const calls: Array<[boolean, string]> = []
  return { calls, fixme: (condition: boolean, description: string) => void calls.push([condition, description]) }
}

test.skip(({ mode }) => mode !== 'mock', 'Pure logic; no browser or stack is involved.')

test.describe('skipFlaky', () => {
  test('marks the test as fixme with the issue and reason in the description @regression', () => {
    const stand = recorder()
    skipFlaky(stand, '#42', 'the popup animation is timing dependent')
    expect(stand.calls).toEqual([[true, 'flaky #42: the popup animation is timing dependent']])
  })

  test('refuses anything that is not an issue number @regression', () => {
    const stand = recorder()
    for (const bad of ['42', '#', '#abc', 'flaky', '']) {
      expect(() => skipFlaky(stand, bad as `#${number}`, 'x'), bad).toThrow(/issue number/)
    }
    expect(stand.calls).toEqual([])
  })

  test('refuses an empty reason @regression', () => {
    expect(() => skipFlaky(recorder(), '#1', '  ')).toThrow(/reason/)
  })
})
