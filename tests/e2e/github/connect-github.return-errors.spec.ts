import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { heading } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'The callback address is all these states need.')

const STATES = [
  ['cancelled', 'Nothing was connected', 'Connect GitHub'],
  ['approval_requested', 'Waiting for an organization owner', 'Connect GitHub'],
  ['already_connected', 'That account is linked to another workspace', 'Choose another account'],
  ['installation_not_accessible', 'You need to be an admin of that GitHub organization', 'Choose another account'],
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

  test('not_admin shows a member who to ask @regression', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/repositories?github=error&reason=not_admin', role: 'reviewer' })

    await expect(heading(page, 'GitHub isn’t connected yet')).toBeVisible()
  })
})
