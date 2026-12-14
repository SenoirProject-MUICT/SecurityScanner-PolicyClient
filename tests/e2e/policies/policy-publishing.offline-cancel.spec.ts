import { openNewPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('cancelling an offline publish', () => {
  test('a cancelled offline publish does not create a policy on reconnect @regression', async ({ mode, team }) => {
    test.skip(mode !== 'stack', 'needs real network requests to fail while offline')

    const page = await team.as('member')
    const policyName = 'Cancelled offline policy'
    const dialog = await openNewPolicy(page, team, policyName)

    // Hold the publish POST open so Cancel always lands while the save is still in
    // flight, rather than racing a request that fails immediately.
    let releasePublish: (() => void) | undefined
    const publishHeld = new Promise<void>((resolve) => { releasePublish = resolve })
    const publishRoute = /\/api\/v1\/policies(?:\?|$)/
    let routeHit = false
    await page.route(publishRoute, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      routeHit = true
      await publishHeld
      await route.abort('internetdisconnected').catch(() => {})
    })

    try {
      await dialog.getByRole('button', { name: 'Publish policy' }).click()
      await expect(dialog.getByRole('button', { name: /Publishing/ })).toBeVisible()
      // Wait until the POST is actually held before cancelling.
      await expect.poll(() => routeHit).toBe(true)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
    } finally {
      releasePublish?.()
    }

    await page.waitForTimeout(1500)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/policies`))
    expect(await team.policy(policyName)).toBeUndefined()
  })
})
