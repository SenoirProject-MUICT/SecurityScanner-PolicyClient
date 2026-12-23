import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { heading } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'The callback address is all these states need.')

const STATES = [
  ['cancelled', 'Nothing was connected', 'Connect GitHub'],
  ['approval_requested', 'Waiting for an organization owner', 'Connect GitHub'],
  ['already_connected', 'That account is linked to another workspace', 'Choose another account'],
  ['installation_not_accessible', 'You need to be an owner of that GitHub organization', 'Choose another account'],
  ['github_error', 'GitHub didn’t finish the connection', 'Try again'],
  ['installation_not_found', 'GitHub didn’t finish the connection', 'Try again'],
  ['expired_state', 'The link from GitHub expired', 'Start again'],
  ['invalid_state', 'The link from GitHub expired', 'Start again'],
] as const

test.describe('Coming back from GitHub without a connection', () => {
  for (const [reason, title, action] of STATES) {
    test(`${reason} takes the empty state’s place with one action @regression @a11y`, async ({ page }) => {
      await seedConfiguredGithubApp(page)
      await openMockWorkspace(page, { path: `/repositories?github=error&reason=${reason}` })

      await expect(heading(page, title)).toBeFocused()
      await expect(page.getByRole('main').getByRole('button')).toHaveText([action])
      await expect(heading(page, 'Review pull requests against your policies')).toHaveCount(0)
      await expect(page.getByRole('main').getByRole('alert')).toHaveCount(title === 'GitHub didn’t finish the connection' ? 1 : 0)
    })
  }

  test('a missing permission says who adds it and who approves it @regression', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/repositories?github=error&reason=permission_missing' })

    await expect(page.getByText('To check who owns an organization, Zentra needs the Members permission (read). The platform owner adds it in the GitHub App’s settings, then an owner of the organization approves it on GitHub.')).toBeVisible()
    await expect(page.getByText(/you need to be an owner/i)).toHaveCount(0)
  })

  test('a missing permission still lets the person use an account of their own @regression @a11y', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/repositories?github=error&reason=permission_missing' })

    await expect(heading(page, 'Zentra needs one more GitHub permission')).toBeFocused()
    // Trying the same thing again cannot help until someone approves, so that is the second choice.
    await expect(page.getByRole('main').getByRole('button')).toHaveText(['Choose another account', 'Try again'])
  })

  test('not_admin shows a member who to ask @regression', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/repositories?github=error&reason=not_admin', role: 'reviewer' })

    await expect(heading(page, 'GitHub isn’t connected yet')).toBeVisible()
  })
})
