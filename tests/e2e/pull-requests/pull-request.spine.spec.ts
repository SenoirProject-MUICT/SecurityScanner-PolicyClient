import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { connectMock } from '../support/mock-pull'

test.skip(({ mode }) => mode !== 'mock', 'mock data only')

async function openFailing(page: import('@playwright/test').Page, workspaceId: string) {
  await connectMock(page, workspaceId)
  await page.goto(`/${workspaceId}/repositories?view=open`)
  await page.getByRole('link').filter({ hasText: 'Expire stale sessions on the client' }).click()
  await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()
}

test.describe('Pull request status panel', () => {
  test('states the blocker once, then the action, then the facts @smoke', async ({ page, team }) => {
    await team.as('admin')
    await openFailing(page, team.workspaceId)

    const panel = page.getByRole('region', { name: 'Merge status' })
    await expect(panel.getByRole('heading', { name: 'Unit tests failed' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
    await expect(panel.getByText('Merging and closing use your own GitHub account.')).toBeVisible()

    const facts = page.getByRole('list', { name: 'Pull request progress' })
    await expect(facts.getByRole('listitem')).toHaveText([/^Checks/, /^Review/, /^Merge/, /^Opened/])
    await expect(facts.getByRole('listitem').nth(0)).toContainText('Unit tests failed')
    await expect(facts.getByRole('listitem').nth(2)).toContainText('No conflicts')
    await expect(facts.getByRole('listitem').nth(3)).toContainText('alex-morgan')
    await expect(facts.getByRole('listitem').nth(3)).toContainText('fix/session-expiry')
    await expect(facts.getByRole('link', { name: 'Open on GitHub' })).toBeVisible()
    await expect(page.getByText('1 of 4 steps done')).toBeVisible()
    // Scanner data does not exist yet, so nothing is invented.
    await expect(facts.getByText('Security scan')).toHaveCount(0)
    // Tabs sit to the right of the panel.
    const panelBox = (await facts.boundingBox())!
    const tabsBox = (await page.getByRole('tablist').boundingBox())!
    expect(tabsBox.x).toBeGreaterThan(panelBox.x + panelBox.width - 1)
  })

  test('the Checks row opens the Pipeline tab @regression', async ({ page, team }) => {
    await team.as('admin')
    await openFailing(page, team.workspaceId)
    await page.getByRole('list', { name: 'Pull request progress' }).getByRole('button', { name: 'See in Pipeline' }).click()
    await expect(page.getByRole('tab', { name: /^Pipeline\b/ })).toHaveAttribute('aria-selected', 'true')
  })

  test('phone: verdict and action first, the facts fold under Details @mobile @a11y', async ({ page, team }) => {
    await team.as('admin')
    await openFailing(page, team.workspaceId)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await expect(page.getByRole('heading', { name: 'Unit tests failed' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Authorize GitHub' })).toBeInViewport()
    const details = page.getByRole('button', { name: /^Details/ })
    await expect(details).toContainText('1 of 4 steps done')
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('list', { name: 'Pull request progress' })).toBeHidden()
    await details.click()
    await expect(details).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('list', { name: 'Pull request progress' }).getByRole('listitem')).toHaveCount(4)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('phone: a closed pull request shows its outcome, not a leftover check @mobile @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.getByRole('link').filter({ hasText: 'infra-config' }).click()
    await page.getByRole('button', { name: 'Closed' }).click()
    await page.getByRole('link').filter({ hasText: 'Pin terraform provider versions' }).click()

    const panel = page.getByRole('region', { name: 'Merge status' })
    await expect(panel.getByRole('heading', { name: 'Closed without merging' })).toBeVisible()
    await expect(panel.getByText('Reopening uses your own GitHub account.')).toBeVisible()
  })
})
