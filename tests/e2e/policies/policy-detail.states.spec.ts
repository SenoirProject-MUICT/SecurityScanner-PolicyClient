import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { statusBar } from '../support/policy-detail'

test.describe('policy detail page states', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Holds and breaks requests in the mock client')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the loading skeleton keeps the status bar where it will be @regression', async ({ team, page }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Skeleton', 'publish')
    await team.as('admin')
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policies', '2500'))
    await page.reload()
    await openPolicy(page, team, id)
    const loading = page.locator('.policy-page[aria-busy="true"]')
    await expect(loading).toBeVisible()
    await expect(page.getByText('Loading policy details…')).toHaveCount(0)
    const before = (await loading.locator('.policy-spine-col-skeleton').boundingBox())!
    await expect(page.getByRole('heading', { level: 1, name: 'Skeleton' })).toBeVisible({ timeout: 10_000 })
    const after = (await page.locator('.policy-spine-col').boundingBox())!
    expect(Math.abs(after.width - before.width)).toBeLessThan(4)
    expect(Math.abs(after.y - before.y)).toBeLessThan(8)
  })

  test('a load error explains itself and Try again loads the policy @regression', async ({ team, page }) => {
    const id = await team.createPolicy('admin', 'Recovers', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Recovers' })).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Couldn’t load this policy' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Back to policies' })).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policies'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Recovers' })).toBeVisible()
  })

  test('opening a policy does not refetch, and coming back online refetches once @regression', async ({ team, page, context }) => {
    const id = await team.createPolicy('admin', 'Calls', 'draft')
    await team.as('admin')
    const calls = (name: string) => page.evaluate((key) => Number(sessionStorage.getItem(`mock-calls:${key}`)) || 0, name)
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Calls' })).toBeVisible()
    await page.waitForTimeout(500)
    const list = await calls('policies')
    const history = await calls('policy-history')
    expect(history).toBe(1)
    await context.setOffline(true)
    await expect(page.getByRole('status').filter({ hasText: 'You’re offline.' })).toBeVisible()
    expect(await calls('policies')).toBe(list)
    await context.setOffline(false)
    await expect.poll(() => calls('policy-history')).toBe(history + 1)
    await page.waitForTimeout(500)
    expect(await calls('policies')).toBe(list + 1)
    expect(await calls('policy-history')).toBe(history + 1)
  })

  test('a policy that does not exist says so @regression', async ({ team, page }) => {
    await team.as('admin')
    await openPolicy(page, team, 'missing-policy')
    await expect(page.getByRole('heading', { name: 'Policy not found' })).toBeVisible()
    await expect(page.getByText('It may have been removed, or it belongs to a workspace you’re not in.')).toBeVisible()
  })

  test('offline shows a banner and pauses edits, then clears when back online @regression', async ({ team, page, context }) => {
    const id = await team.createPolicy('admin', 'Offline', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Offline' })).toBeVisible()
    await context.setOffline(true)
    const banner = page.getByRole('status').filter({ hasText: 'You’re offline. This is the last version we loaded.' })
    await expect(banner).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled()
    await context.setOffline(false)
    await expect(banner).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled()
  })

  test('a long history shows five rows, then expands in place @regression', async ({ team, page }) => {
    const id = await team.createPolicy('admin', 'History', 'draft')
    await team.as('admin')
    await page.evaluate(([key, policyId, wid]) => {
      const events = Array.from({ length: 8 }, (_, index) => ({ id: `e${index}`, workspaceId: wid, policyId, policyName: 'History', policyVersion: 1, action: index % 2 ? 'deactivated' : 'reactivated', actorId: 'mock-e2e-admin', actorName: 'Alex Admin', note: '', selfApproved: false, occurredAt: new Date(Date.now() - index * 3_600_000).toISOString() }))
      localStorage.setItem(key as string, JSON.stringify([...JSON.parse(localStorage.getItem(key as string) ?? '[]'), ...events]))
    }, [mockKeys.history, id, team.workspaceId] as const)
    await openPolicy(page, team, id)
    const spine = page.getByRole('complementary', { name: 'Lifecycle' })
    await expect(spine.getByRole('button', { name: '6 earlier events' })).toBeVisible()
    await spine.getByRole('button', { name: '6 earlier events' }).click()
    await expect(spine.getByRole('button', { name: 'Show fewer events' })).toBeVisible()
    await spine.getByRole('button', { name: 'Show fewer events' }).click()
    await expect(spine.getByRole('button', { name: '6 earlier events' })).toBeVisible()
  })

  test('a policy with no history says changes will appear here @regression', async ({ team, page }) => {
    const id = await team.createPolicy('admin', 'Fresh', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByText('No history yet. Changes from now on appear here.')).toBeVisible()
  })
})
