import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

test.describe('policy switch permissions', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock personas')
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const persona of ['admin', 'security_admin'] as const) {
    test(`${persona} sees switches only on approved non-ended policies @regression`, async ({ team }) => {
      await team.setReview(false)
      await team.createPolicy('admin', 'Published rule', 'publish')
      await team.createPolicy('admin', 'Draft rule', 'draft')
      const endedId = await team.createPolicy('admin', 'Ended rule', 'draft')
      const page = await team.as(persona)
      await setMockPolicy(page, endedId, { status: 'active', effectiveUntil: '2000-01-01' })

      await openPolicies(page, team)
      await expect(page.getByRole('switch', { name: 'On or off: Published rule' })).toBeVisible()
      await expect(page.getByRole('switch', { name: 'On or off: Draft rule' })).toHaveCount(0)
      await expect(page.getByRole('switch', { name: 'On or off: Ended rule' })).toHaveCount(0)
    })
  }

  test('reviewer sees icon and short word with no switch @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Published rule', 'publish')
    const offId = await team.createPolicy('admin', 'Off rule', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, offId, { status: 'inactive' })

    await team.as('reviewer')
    await openPolicies(page, team)

    const onRow = page.getByRole('link', { name: 'Published rule', exact: true }).locator('.policy-entry-status')
    const offRow = page.getByRole('link', { name: 'Off rule', exact: true }).locator('.policy-entry-status')
    await expect(onRow.locator('.st-word')).toHaveText('On')
    await expect(onRow.locator('.policy-status-mark')).toBeVisible()
    await expect(offRow.locator('.st-word')).toHaveText('Off')
    await expect(offRow.locator('.policy-status-mark')).toBeVisible()
    await expect(page.getByRole('switch')).toHaveCount(0)
  })
})
