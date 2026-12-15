import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The mock client can be told to fail one request in a tab.')

const unlinked = 'This repository is no longer linked to the workspace.'

test.describe('Repository page when it cannot load', () => {
  test('says the load failed, never that the repository was unlinked @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'payments-api')
    await page.evaluate(() => sessionStorage.setItem('mock-fail:repository-connections', '1'))
    await page.reload()

    await expect(page.getByRole('heading', { level: 1, name: 'Couldn’t load repository' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('alert')).toContainText('The server is not responding')
    await expect(page.getByText(unlinked)).toHaveCount(0)

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:repository-connections'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'payments-api' })).toBeVisible()
  })

  test('says a repository is unlinked only after a successful load that lacks it @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.goto(`/${team.workspaceId}/repositories/not-a-repository`)

    await expect(page.getByRole('heading', { level: 1, name: 'Repository not available' })).toBeVisible()
    await expect(page.getByText(unlinked)).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})
