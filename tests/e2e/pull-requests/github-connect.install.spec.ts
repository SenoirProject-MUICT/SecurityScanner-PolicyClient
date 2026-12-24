import { expect, test } from '../support/fake-github'

test.describe('Connecting GitHub', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test('installing the App imports the repositories and their pull requests @smoke', async ({ admin, team, github }) => {
    await admin.goto(`/${team.workspaceId}/repositories?view=repositories`)

    for (const name of ['web-app', 'api-service']) {
      const row = admin.getByRole('link').filter({ hasText: name })
      await expect(row).toHaveAttribute('title', `${github.login}/${name}`)
      await expect(row).toHaveAccessibleName(/open pull request/)
    }
    await expect(admin.getByRole('main').getByRole('button', { name: /^Synced/ })).toBeVisible()
    await admin.goto(github.repositoryPath('web-app'))
    await expect(admin.getByRole('link').filter({ hasText: 'Rotate session tokens' })).toBeVisible()
  })

  test('a member is told to ask an admin @regression', async ({ team }) => {
    const member = await team.as('member')

    await member.goto(`/${team.workspaceId}/repositories`)

    await expect(member.getByRole('heading', { name: 'GitHub isn’t connected yet' })).toBeVisible()
    await expect(member.getByText(/^Only a workspace owner can connect it\. Ask /)).toBeVisible()
    await expect(member.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
  })
})
