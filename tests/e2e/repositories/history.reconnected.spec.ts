import { connectMockAccount, REPO, scanList, seedHistory } from '../support/disconnected-history'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The history is seeded into the mock server.')

const noAccess = 'The GitHub App has no access to this repository'

// The account was disconnected and connected again, without giving the App this repository.
for (const persona of ['owner', 'security_admin'] as const) {
  test.describe(`The same account connected again, seen by the ${persona}`, () => {
    test('the history says access is missing, not the account @regression', async ({ team }) => {
      const page = await team.as('owner')
      await connectMockAccount(page, team)
      await team.as(persona)
      await seedHistory(page, team)
      await page.goto(`/${team.workspaceId}/repositories/${REPO}`)

      await expect(page.getByRole('status').filter({ hasText: persona === 'owner'
        ? 'This history is read-only. Give the GitHub App access to this repository again to bring it back.'
        : `${noAccess}, so this history is read-only. Only the workspace owner can change which repositories the App can access.` })).toBeVisible()
      await expect(page.getByRole('main')).not.toContainText('acme-labs is disconnected')
    })

    test('a scan says access is missing @regression', async ({ team }) => {
      const page = await team.as('owner')
      await connectMockAccount(page, team)
      await team.as(persona)
      await seedHistory(page, team)
      await page.goto(`/${team.workspaceId}/repositories/${REPO}/scans/kept-scan-121`)

      await expect(page.getByRole('status').filter({ hasText: `${noAccess}, so this scan is read-only` })).toBeVisible()
      await expect(page.getByRole('main')).not.toContainText('acme-labs is disconnected')
    })

    test('a review on hold waits for the repository to return @regression', async ({ team }) => {
      const page = await team.as('owner')
      await connectMockAccount(page, team)
      await team.as(persona)
      await seedHistory(page, team)
      await page.goto(`/${team.workspaceId}/security-reviews/kept-review-open`)

      await expect(page.getByRole('status').filter({ hasText: `${noAccess}, so this review is read-only` })).toBeVisible()
      await expect(page.getByRole('complementary', { name: 'Decision', exact: true })).toContainText('When the repository returns, it goes back to Riley Secadmin.')
      await expect(page.getByRole('main')).not.toContainText('acme-labs is')
    })
  })
}

test.describe('When a read fails', () => {
  test('an old pull request link offers to try again @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedHistory(page, team)
    await page.evaluate(() => sessionStorage.setItem('e2e-history-fail', '1'))
    await page.goto(`/${team.workspaceId}/repositories/${REPO}/request-removed`)

    await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t load this pull request' })).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('e2e-history-fail'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: 'This pull request’s copy is gone' })).toBeVisible()
  })

  test('the owner is not told to connect an account that may be connected @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedHistory(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:repository-connections', '1'))
    await page.goto(`/${team.workspaceId}/repositories/${REPO}`)

    const notice = page.getByRole('status').filter({ hasText: 'This history is read-only. The GitHub connection couldn’t be checked just now.' })
    await expect(notice).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:repository-connections'))
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
  })
})
