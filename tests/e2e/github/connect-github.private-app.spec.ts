import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp, setAppVisibility, setOfferedAccounts } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'
import { heading } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'The mock client answers the visibility check.')

const CHOOSE = '/repositories?github=choose&token=mock-choose'

test.describe('While the GitHub App is private', () => {
  test('the picker says why no other account can be added @regression', async ({ page }) => {
    await seedPlatform(page)
    await seedConfiguredGithubApp(page)
    await setAppVisibility(page, 'private')
    await openMockWorkspace(page, { path: CHOOSE })

    await expect(page.getByText('Other accounts can’t be added while Zentra’s GitHub App is private. Ask the platform owner to make it public.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Use another GitHub account' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Make it public' })).toHaveCount(0)
  })

  test('only the platform owner gets the link, also with no account to offer @regression @a11y', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await seedConfiguredGithubApp(page)
    await setAppVisibility(page, 'private')
    await setOfferedAccounts(page, '0')
    await openMockWorkspace(page, { path: CHOOSE })

    await expect(heading(page, 'None of your GitHub accounts can use Zentra yet')).toBeVisible()
    await page.getByRole('button', { name: 'Make the app public' }).click()
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'GitHub App' })).toBeVisible()
  })

  for (const visibility of ['public', 'unknown'] as const) {
    test(`the picker claims nothing when visibility is ${visibility} @regression`, async ({ page }) => {
      await seedConfiguredGithubApp(page)
      await setAppVisibility(page, visibility)
      await openMockWorkspace(page, { path: CHOOSE })

      await expect(page.getByRole('button', { name: 'Use another GitHub account' })).toBeVisible()
      await expect(page.getByText(/is private/)).toHaveCount(0)
    })
  }
})
