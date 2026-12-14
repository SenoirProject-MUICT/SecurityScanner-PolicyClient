import { openNewPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('cancelling an offline publish', () => {
  test('a cancelled offline publish does not create a policy on reconnect @regression', async ({ mode, team }) => {
    test.skip(mode !== 'stack', 'needs real network requests to fail while offline')

    const page = await team.as('member')
    const policyName = 'Cancelled offline policy'
    const dialog = await openNewPolicy(page, team, policyName)

    const context = page.context()
    await context.setOffline(true)
    try {
      await dialog.getByRole('button', { name: 'Publish policy' }).click()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
    } finally {
      await context.setOffline(false)
    }

    await page.waitForTimeout(1500)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/policies`))
    expect(await team.policy(policyName)).toBeUndefined()
  })
})
