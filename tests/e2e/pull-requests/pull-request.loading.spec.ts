import { expect, test } from '../support/fixtures'
import { openPullFromList } from '../support/mock-pull'

const layoutShift = () => {
  const w = window as unknown as { __cls: number }
  w.__cls = 0
  new PerformanceObserver((list) => { for (const entry of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) if (!entry.hadRecentInput) w.__cls += entry.value }).observe({ type: 'layout-shift', buffered: true })
}

test.describe('Pull request loading', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('the description does not move when the live status arrives @regression', async ({ page, team }) => {
    await team.as('admin')
    await page.addInitScript(() => sessionStorage.setItem('mock-delay:pull-request-status', '2500'))
    await page.addInitScript(layoutShift)
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')

    const description = page.getByRole('region', { name: 'Description' })
    await expect(description).toContainText('token bucket')
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible()
    const before = (await description.boundingBox())!.y
    // The merge bar and the checks hold their final space, so nothing above or below them has to jump.
    await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
    const after = (await description.boundingBox())!.y
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls)).toBeLessThan(0.05)
  })

  test('opened by its address, the whole page settles together @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')
    await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible()
    const address = page.url()

    await page.addInitScript(() => { sessionStorage.setItem('mock-delay:review-request', '1500'); sessionStorage.setItem('mock-delay:pull-request-status', '1500') })
    await page.addInitScript(layoutShift)
    await page.goto(address)
    await expect(page.getByRole('status').filter({ hasText: 'Loading pull request' }).first()).toBeAttached()
    // While anything is loading, no real data shows beside a placeholder.
    await expect(page.getByRole('region', { name: 'Description' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Changed files' })).toHaveCount(0)

    await expect(page.getByRole('heading', { name: 'Changed files' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible({ timeout: 10_000 })
    expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls)).toBeLessThan(0.1)
  })
})
