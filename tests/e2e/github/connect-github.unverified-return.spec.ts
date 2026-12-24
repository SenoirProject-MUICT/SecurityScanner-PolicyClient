import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { heading, startSignedIn } from '../support/onboarding'

test.skip(({ mode }) => mode !== 'mock', 'The callback address is all these states need.')

// A return the server could not tie to a workspace lands on "/", whatever the check found.
const RETURNS = ['reason=invalid_state', 'reason=expired_state', 'reason=github_error', 'reason=%3Cb%3EPay+us%3C%2Fb%3E']
const SENTENCE = 'GitHub wasn’t connected. To try again, open your workspace and choose Connect GitHub on its Repositories page.'

const NO_WORKSPACE_SENTENCE = 'GitHub wasn’t connected. Create or join a workspace first; its owner can then choose Connect GitHub on the Repositories page.'

test.describe('A return from GitHub that names no workspace', () => {
  test('a person with no workspace is told on the setup screen, and can dismiss it @regression @a11y', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    await page.goto('/?github=error&reason=invalid_state')

    await expect(page.getByRole('alert')).toContainText(NO_WORKSPACE_SENTENCE)
    await expect(heading(page, 'Set up your workspace')).toBeVisible()

    await page.getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByText(NO_WORKSPACE_SENTENCE)).toHaveCount(0)
    await expect(page).toHaveURL('/')
  })

  for (const query of RETURNS) {
    test(`${query} says so on the Workspaces page, with the same words @regression @a11y`, async ({ page }) => {
      await seedConfiguredGithubApp(page)
      await openMockWorkspace(page)
      await page.goto(`/?github=error&${query}`)

      await expect(page.getByRole('alert')).toContainText(SENTENCE)
      await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
      await expect(page.getByText('Pay us')).toHaveCount(0)
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    })
  }

  test('dismissing it clears the address, and it stays gone @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.goto('/?github=error&reason=invalid_state')

    await page.getByRole('button', { name: 'Dismiss' }).click()

    await expect(page.getByText(SENTENCE)).toHaveCount(0)
    await expect(page).toHaveURL('/')
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
    await expect(page.getByText(SENTENCE)).toHaveCount(0)
  })

  test('the sentence and its button fit a phone @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page, { shell: false })
    await page.goto('/?github=error&reason=invalid_state')

    await expect(page.getByText(SENTENCE)).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Dismiss' })).toBeInViewport({ ratio: 1 })
  })
})
