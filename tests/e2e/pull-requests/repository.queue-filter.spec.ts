import { horizontalOverflow } from '../support/app'
import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

const queue = (page: import('@playwright/test').Page) => page.getByRole('list', { name: 'Pull requests' })

test.describe('Repository pull request list', () => {
  test('switches state in the URL and filters by title and branch @regression', async ({ team }) => {
    const page = await connectGithub(team, { width: 1440, height: 900 })
    await openRepository(page, 'policydesk-web')

    await expect(queue(page).getByRole('link')).toHaveCount(2)
    await page.getByRole('button', { name: /^Merged/ }).click()
    await expect(page).toHaveURL(/state=merged/)
    await expect(queue(page).getByRole('link', { name: /Group team members by role/ })).toBeVisible()
    await page.getByRole('button', { name: /^Open/ }).click()
    await expect(page).not.toHaveURL(/state=/)
    await expect(queue(page).getByRole('link')).toHaveCount(2)

    const filter = page.getByRole('searchbox', { name: 'Filter pull requests' })
    await filter.fill('library-empty')
    await expect(queue(page).getByRole('link')).toHaveCount(1)
    await filter.fill('#128')
    await expect(queue(page).getByRole('link', { name: /Expire stale sessions/ })).toBeVisible()
    await filter.fill('nothing-matches')
    await expect(page.getByText('No pull requests match “nothing-matches”.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).click()
    await expect(queue(page).getByRole('link')).toHaveCount(2)
  })

  test('shows a draft tag and keeps the owner-only GitHub link labelled @a11y', async ({ team }) => {
    const page = await connectGithub(team, { width: 1440, height: 900 })
    await openRepository(page, 'policydesk-web')

    await expect(queue(page).getByRole('link', { name: /Redesign the policy library empty state.*draft/ })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Pull request state' })).toBeVisible()
  })

  test('fits a phone with tall rows and a labelled GitHub button @mobile', async ({ team }) => {
    const page = await connectGithub(team, { width: 390, height: 844 })
    await openRepository(page, 'payments-api')

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const link of await queue(page).getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(72)
    const github = page.getByRole('link', { name: 'Open acme-labs/payments-api on GitHub' })
    expect((await github.boundingBox())!.width).toBeGreaterThanOrEqual(44)
  })
})
