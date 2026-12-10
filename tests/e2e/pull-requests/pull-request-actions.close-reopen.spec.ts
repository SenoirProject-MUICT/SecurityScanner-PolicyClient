import { action, authorizeGithub, expect, githubLogin, openPull, test } from '../support/fake-github'

test.describe('Closing and reopening a pull request', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test('closes after confirmation and can reopen @smoke', async ({ admin, github }) => {
    await openPull(admin, github.path(15))
    await authorizeGithub(admin)

    await action(admin, 'Close pull request').click()
    const confirm = admin.getByRole('alertdialog')
    await expect(confirm).toContainText('without merging it')
    expect(await github.writes()).toEqual([])
    await confirm.getByRole('button', { name: 'Close pull request' }).click()
    await expect(admin.locator('#reopen-pull-request')).toBeVisible()
    expect(github.row(15)).toMatch(/^closed\|/)

    await action(admin, 'Reopen pull request').click()
    await confirm.getByRole('button', { name: 'Reopen pull request' }).click()
    await expect(admin.locator('#close-pull-request')).toBeVisible()
    expect(github.row(15)).toMatch(/^open\|/)
    expect(await github.writes()).toEqual(['close', 'reopen'].map((name) => ({ action: name, repository: 'web-app', number: 15, by: githubLogin })))
  })

  test('explains why GitHub will not reopen @regression', async ({ admin, github }) => {
    await github.pull(15, { state: 'closed', closedAt: new Date().toISOString(), branchDeleted: true })
    await openPull(admin, github.path(15))
    await authorizeGithub(admin)

    await action(admin, 'Reopen pull request').click()
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Reopen pull request' }).click()

    await expect(admin.getByRole('alertdialog')).toContainText('The head branch was deleted.')
  })
})
