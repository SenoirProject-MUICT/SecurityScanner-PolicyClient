import { openNewPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('policy editor summary auto-grow', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('shows every line of a long summary without an inner scrollbar @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Long summary')
    const summary = dialog.getByLabel(/Summary/)

    const emptyHeight = await summary.evaluate((element) => element.getBoundingClientRect().height)
    // Six lines minimum, per the form design.
    expect(emptyHeight).toBeGreaterThanOrEqual(140)

    await summary.fill(Array.from({ length: 24 }, (_, index) => `Reviewer note line ${index + 1} about this policy.`).join('\n'))

    await expect.poll(async () => summary.evaluate((element) => element.getBoundingClientRect().height))
      .toBeGreaterThan(emptyHeight + 120)

    const measurements = await summary.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overflowY: getComputedStyle(element).overflowY,
    }))
    // The textarea never scrolls by itself; the dialog body is the scroll container.
    expect(Math.abs(measurements.scrollHeight - measurements.clientHeight)).toBeLessThanOrEqual(1)
    expect(measurements.overflowY).toBe('hidden')
  })
})
