import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp, setAppVisibility } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { heading } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'The mock client holds the GitHub state.')

test.describe('A workspace without GitHub', () => {
  test('asks the owner one thing, without talking about the app @smoke @a11y', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await setAppVisibility(page, 'private')
    await openMockWorkspace(page, { path: '/repositories' })
    const main = page.getByRole('main')

    await expect(heading(page, 'Review pull requests against your policies')).toBeVisible()
    await expect(main.getByText('Connect the GitHub account or organization this workspace works in, and its pull requests appear here.')).toBeVisible()
    await expect(main.getByRole('button')).toHaveText(['Connect GitHub'])
    await expect(main.getByText('GitHub opens in this tab and asks which account.')).toBeVisible()
    await expect(main.getByText(/\bapp\b/i)).toHaveCount(0)
  })

  test('tells a member which owner to ask, by name only @regression @a11y', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/repositories', role: 'developer' })

    await expect(heading(page, 'GitHub isn’t connected yet')).toBeVisible()
    await expect(page.getByText('Only a workspace owner can connect it. Ask Mai Tanaka.')).toBeVisible()
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0)
    await expect(page.getByRole('main').getByText('mai@example.com')).toHaveCount(0)
  })
})
