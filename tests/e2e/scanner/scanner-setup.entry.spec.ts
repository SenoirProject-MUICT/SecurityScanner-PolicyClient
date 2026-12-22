import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories.')

test.describe('Set up scanner entry on the Scanner tab', () => {
  test('a repository without a scanner opens the wizard from the one setup button @smoke', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'infra-config')
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await expect(page.getByRole('button', { name: /Set up scanner/ })).toHaveCount(1)
    await page.getByRole('button', { name: 'Set up scanner for me' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Set up the scanner for infra-config' })).toBeVisible()
  })

  test('the same button reads View setup pull request while one is open @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'infra-config')
    await page.evaluate(() => sessionStorage.setItem('mock-setup:existing_pr', '1'))
    await page.reload()
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await expect(page.getByRole('button', { name: /Set up scanner/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'View setup pull request' }).click()
    await expect(page.getByRole('heading', { name: /Pull request #\d+ is already open/ })).toBeVisible()
  })

  test('a reviewer sees no setup button @regression', async ({ team }) => {
    await connectGithub(team)
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await openRepository(page, 'infra-config')
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await expect(page.getByRole('heading', { name: 'No scanner on this repository yet' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Set up scanner|View setup/ })).toHaveCount(0)
    await expect(page.getByText('Ask a security admin or the workspace owner')).toBeVisible()
  })

  test('a reviewer who types the wizard address is turned away @regression', async ({ team }) => {
    const admin = await connectGithub(team)
    await openRepository(admin, 'infra-config')
    const address = `${admin.url().split('?')[0]}/scanner-setup`
    const page = await team.as('reviewer')
    await page.goto(address)

    await expect(page.getByRole('heading', { name: /Set up the scanner/ })).toHaveCount(0)
    await expect(page).not.toHaveURL(/scanner-setup/)
  })
})
