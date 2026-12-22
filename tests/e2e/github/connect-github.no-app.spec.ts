import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'
import { heading } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'The mock client can be a server without a GitHub App.')

test.describe('A server without a GitHub App', () => {
  test('sends the platform owner to set it up @regression @a11y', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await openMockWorkspace(page, { path: '/repositories', githubApp: 'none' })

    await expect(heading(page, 'Set up GitHub for this server first')).toBeVisible()
    await page.getByRole('button', { name: 'Set up the GitHub App' }).click()
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'GitHub App' })).toBeVisible()
  })

  test('tells a workspace owner who has to act @regression', async ({ page }) => {
    await seedPlatform(page)
    await openMockWorkspace(page, { path: '/repositories', githubApp: 'none' })

    await expect(heading(page, 'GitHub isn’t available on this server yet')).toBeVisible()
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0)
  })

  test('tells a member to ask a workspace owner @regression', async ({ page }) => {
    await seedPlatform(page)
    await openMockWorkspace(page, { path: '/repositories', githubApp: 'none', role: 'developer' })

    await expect(heading(page, 'GitHub isn’t connected yet')).toBeVisible()
  })
})
