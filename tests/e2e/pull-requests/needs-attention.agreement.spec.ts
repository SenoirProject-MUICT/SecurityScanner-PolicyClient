import {
  countAttentionPullRequests,
  pullRequestNeedsAttention,
  summarizeRepositoryAttention,
  type AttentionPullRequestLike,
} from '../../../apps/client/src/libs/repositories/attention'
import { OUT_OF_DATE_AFTER_MS } from '../../../apps/client/src/libs/repositories/sync-health'
import { expect, test, type Team } from '../support/fixtures'

test.describe('Shared Needs attention rule', () => {
  test('counts only open pull requests with failing checks across repos @regression', () => {
    const requests: AttentionPullRequestLike[] = [
      { repositoryId: 'repo-a', state: 'open', checksState: 'failure', isDraft: false, updatedAt: '2026-12-14T10:00:00Z' },
      { repositoryId: 'repo-a', state: 'open', checksState: 'failure', isDraft: true, updatedAt: '2026-12-14T11:00:00Z' },
      { repositoryId: 'repo-a', state: 'open', checksState: 'pending', isDraft: false, updatedAt: '2026-12-14T12:00:00Z' },
      { repositoryId: 'repo-b', state: 'open', checksState: 'success', isDraft: false, updatedAt: '2026-12-14T09:00:00Z' },
      { repositoryId: 'repo-b', state: 'open', checksState: null, isDraft: true, updatedAt: '2026-12-14T08:00:00Z' },
      { repositoryId: 'repo-b', state: 'closed', checksState: 'failure', isDraft: false, updatedAt: '2026-12-14T12:30:00Z' },
      { repositoryId: 'repo-b', state: 'merged', checksState: 'failure', isDraft: false, updatedAt: '2026-12-14T12:45:00Z' },
    ]

    expect(pullRequestNeedsAttention(requests[0])).toBe(true)
    expect(pullRequestNeedsAttention(requests[2])).toBe(false)
    expect(pullRequestNeedsAttention(requests[5])).toBe(false)
    expect(pullRequestNeedsAttention(requests[6])).toBe(false)

    const total = countAttentionPullRequests(requests)
    const summaries = summarizeRepositoryAttention(requests)
    const sumAcrossRepos = [...summaries.values()].reduce((sum, entry) => sum + entry.failing, 0)

    expect(total).toBe(2)
    expect(sumAcrossRepos).toBe(total)
    expect(summaries.get('repo-a')).toEqual({ failing: 2, drafts: 1, updatedAt: '2026-12-14T12:00:00Z' })
    expect(summaries.get('repo-b')).toEqual({ failing: 0, drafts: 1, updatedAt: '2026-12-14T09:00:00Z' })
  })
})

test.describe('Overview and Repositories agree on Needs attention', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

  async function connectGithub(team: Team) {
    // Overview shows the Getting started screen until the workspace has at least one policy.
    await team.createPolicy('admin', 'Security baseline')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
    return page
  }

  async function readRepositoriesFailingTotal(page: Awaited<ReturnType<typeof connectGithub>>) {
    const links = await page.getByRole('region', { name: 'Repositories' }).getByRole('link').all()
    let total = 0
    for (const link of links) {
      const label = (await link.getAttribute('aria-label')) ?? ''
      const match = label.match(/(\d+) with failing checks/)
      if (match) total += Number(match[1])
    }
    return total
  }

  async function readOverviewFailingTotal(page: Awaited<ReturnType<typeof connectGithub>>, workspaceId: string) {
    await page.goto(`/${workspaceId}`)
    const needs = page.locator('.ov-needs')
    const item = needs.locator('li[data-need="blocked"]')
    await expect(item).toBeVisible()
    const headingText = (await item.locator('h3').innerText()).trim()
    const match = headingText.match(/^(\d+)/)
    return match ? Number(match[1]) : 0
  }

  test('matches between Overview and Repositories when sync is fresh @smoke', async ({ team }) => {
    const page = await connectGithub(team)
    const list = page.getByRole('region', { name: 'Repositories' })
    await expect(list.getByRole('link').filter({ hasText: 'policydesk-web' })).toContainText('2 with failing checks')
    const reposTotal = await readRepositoriesFailingTotal(page)
    const overviewTotal = await readOverviewFailingTotal(page, team.workspaceId)

    expect(overviewTotal).toBe(3)
    expect(reposTotal).toBe(overviewTotal)
  })

  test('still matches between Overview and Repositories when full sync is stale @smoke', async ({ team }) => {
    const page = await connectGithub(team)
    await page.evaluate(({ workspaceId, age }) => {
      const key = 'policy-desk.repositories.v2'
      const store = JSON.parse(localStorage.getItem(key)!)
      const { connection } = store[workspaceId]
      const then = new Date(Date.now() - age).toISOString()
      connection.lastSyncedAt = then
      for (const repository of connection.repositories) {
        if (repository.lastSyncedAt) repository.lastSyncedAt = then
      }
      localStorage.setItem(key, JSON.stringify(store))
    }, { workspaceId: team.workspaceId, age: 2 * OUT_OF_DATE_AFTER_MS })
    await page.reload()

    const list = page.getByRole('region', { name: 'Repositories' })
    await expect(list.getByRole('link').filter({ hasText: 'policydesk-web' })).toContainText('2 with failing checks')
    const reposTotal = await readRepositoriesFailingTotal(page)
    const overviewTotal = await readOverviewFailingTotal(page, team.workspaceId)

    expect(overviewTotal).toBe(3)
    expect(reposTotal).toBe(overviewTotal)
  })
})
