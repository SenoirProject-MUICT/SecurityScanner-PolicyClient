import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectMock, openPullTab, setMockStorage } from '../support/mock-pull'

/** Opens #131 on a commit where the pull request title check was re-run until it passed. */
async function openRerunPull(page: Page, workspaceId: string, extra: Record<string, string> = {}) {
  await connectMock(page, workspaceId)
  await setMockStorage(page, { 'mock-scenario:checks': 'repeated-runs', 'mock-scenario:scans': 'none', ...extra })
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  await page.getByRole('link', { name: /Redesign the policy library empty state/ }).click()
  await openPullTab(page, 'Pipeline')
}

test.describe('Checks diagram with workflow jobs', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('the diagram keeps its place and every check when the jobs finish loading @regression', async ({ page, team }) => {
    // The jobs answer only when the test moves the clock on, however slow the machine is.
    await page.clock.install()
    await team.as('admin')
    await openRerunPull(page, team.workspaceId, { 'mock-delay:workflow-checks': '600000' })
    const rail = page.getByRole('group', { name: 'Checks in start order' })
    const runs = page.getByRole('region', { name: /^Workflow runs on/ })
    await expect(rail.getByRole('group', { name: 'Policy Platform, 3 checks' })).toBeVisible()
    await expect(page.getByText('No security scan for this pull request yet.')).toBeVisible()
    await expect(runs).toBeHidden()
    const before = await rail.boundingBox()

    await page.clock.fastForward(601_000)
    await expect(runs).toBeVisible()
    await expect(rail.getByRole('group', { name: 'Policy Platform, 3 checks' })).toBeVisible()
    await expect(rail.getByRole('button')).toHaveCount(6)
    expect(await rail.boundingBox()).toEqual(before)
  })

  test('shows the newest run of a check in the diagram and keeps older runs in the list @regression', async ({ page, team }) => {
    await team.as('admin')
    await openRerunPull(page, team.workspaceId)
    const rail = page.getByRole('group', { name: 'Checks in start order' })
    await expect(rail.getByRole('group', { name: 'PR title, 1 check' }).getByRole('button')).toHaveAccessibleName(/^Conventional Commits title, Successful/)
    await expect(page.getByRole('region', { name: /^Workflow runs on/ }).getByRole('heading', { name: 'PR title' })).toHaveCount(3)
    await expect(page.getByRole('list', { name: 'Pull request progress' })).not.toContainText('failed')
  })

  for (const tag of ['@a11y @regression', '@mobile']) {
    test(`opens the job log and the run from a check in the diagram ${tag}`, async ({ page, team }) => {
      await team.as('admin')
      await openRerunPull(page, team.workspaceId)
      await expect(page.getByRole('region', { name: /^Workflow runs on/ })).toBeVisible()
      // A phone folds each stage; opening the stage shows the same checks.
      const stage = page.getByRole('button', { name: /^CodeQL \d of \d$/ })
      if (await stage.isVisible()) await stage.click()
      await page.getByRole('button', { name: /^Analyze \(python\), Successful/ }).click()
      const detail = page.getByRole('dialog').filter({ hasText: 'Analyze (python)' })
      await expect(detail.getByRole('link', { name: 'Open run on GitHub' })).toHaveAttribute('href', /\/actions\/runs\/60$/)
      await detail.getByRole('button', { name: 'View log for Analyze (python)' }).click()
      await expect(page.getByRole('dialog', { name: 'Analyze (python)' }).getByLabel('Job log text')).toBeVisible()
    })
  }
})
