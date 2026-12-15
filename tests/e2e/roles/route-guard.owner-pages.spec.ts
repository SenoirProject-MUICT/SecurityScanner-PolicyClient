import { expect, test } from '../support/fixtures'

/** Typing a URL is not a way in: the guard replaces non-owners to the Overview with one notice. */
test.describe('owner-only routes', () => {
  for (const route of ['team', 'workspace-management']) {
    for (const persona of ['security_admin', 'reviewer'] as const) {
      test(`replaces ${persona} off /${route} with one notice @regression`, async ({ team }) => {
        const page = await team.as(persona)
        await page.goto(`/${team.workspaceId}/${route}`)

        await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
        const notice = page.getByText('Only the workspace owner can open this page')
        await expect(notice).toBeVisible()
        // One notice, not one per guarded route.
        await expect(notice).toHaveCount(1)
        await expect(page.getByRole('heading', { name: 'Team members' })).toHaveCount(0)
        await expect(page.getByRole('heading', { name: 'Workspace settings' })).toHaveCount(0)
      })
    }
  }

  test('the owner opens both pages @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/team`)
    await expect(page.getByRole('heading', { name: 'Team members' })).toBeVisible()
    await page.goto(`/${team.workspaceId}/workspace-management`)
    await expect(page.getByRole('heading', { name: 'Workspace settings' })).toBeVisible()
  })
})

test.describe('writer-only routes', () => {
  test('a reviewer is replaced off the assistant, which creates policies @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/assistant`)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    await expect(page.getByText('Only a security admin or the workspace owner can open this page')).toBeVisible()
    await expect(page.getByPlaceholder(/Tell me|policy/i)).toHaveCount(0)
  })

  test('a security admin may draft with the assistant @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    await page.goto(`/${team.workspaceId}/assistant`)
    await expect(page.getByText('Policy assistant', { exact: true })).toBeVisible()
  })
})
