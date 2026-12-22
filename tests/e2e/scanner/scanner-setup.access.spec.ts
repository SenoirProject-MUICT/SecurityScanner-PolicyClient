import { expect, test } from '../support/fixtures'
import { connectGithub, openRepository } from '../support/code-review'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories.')

test.describe('Set up scanner access', () => {
  test('a reviewer sees no entry and is sent away from the page @regression', async ({ team }) => {
    await connectGithub(team)
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/repositories`)
    const list = page.getByRole('region', { name: 'Repositories' })
    if (await list.isVisible()) {
      await openRepository(page, 'payments-api')
      await expect(page.getByRole('link', { name: 'Set up scanner' })).toHaveCount(0)
    }
    await page.goto(`/${team.workspaceId}/repositories/any/scanner-setup`)
    await expect(page.getByRole('heading', { name: /Set up the scanner/ })).toHaveCount(0)
  })
})
