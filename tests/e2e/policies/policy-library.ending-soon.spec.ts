import { policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

test.describe('policy library ending soon sort', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('lists upcoming end dates first, then no end date, then ended policies @regression', async ({ team, page }) => {
    await page.clock.setFixedTime(new Date(2027, 0, 15, 12))
    await team.as('admin')
    const endDates: [name: string, effectiveUntil: string | null][] = [
      ['Ended long ago', '2026-06-01'],
      ['No end date', null],
      ['Ends next week', '2027-01-22'],
      ['Ended yesterday', '2027-01-14'],
      ['Ends today', '2027-01-15'],
    ]
    for (const [name, effectiveUntil] of endDates) {
      await setMockPolicy(page, await team.createPolicy('admin', name), { effectiveUntil })
    }

    await page.goto(`/${team.workspaceId}/policies`)
    await expect(policyCard(page, 'Ends today')).toBeVisible()
    await page.getByRole('button', { name: 'Newest changes' }).click()
    await page.getByRole('menuitem', { name: 'Ending soon' }).click()

    const rows = page.getByRole('feed').getByRole('link')
    await expect(rows).toHaveCount(endDates.length)
    const expected = ['Ends today', 'Ends next week', 'No end date', 'Ended yesterday', 'Ended long ago']
    for (const [index, name] of expected.entries()) await expect(rows.nth(index)).toHaveAccessibleName(name)
  })
})
