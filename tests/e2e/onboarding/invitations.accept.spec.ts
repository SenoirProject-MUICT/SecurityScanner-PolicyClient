import { expect, test } from '../support/fixtures'
import { openInvites } from '../support/invitations'
import { createOption, heading, pickerWasShown, watchForPicker } from '../support/onboarding'

test.describe.configure({ timeout: 120_000 })

test.describe('accepting an invitation', () => {
  test('a user with no workspace accepts from the setup screen and opens that workspace @smoke', async ({ page, mode }) => {
    const session = await openInvites(page, mode)
    await expect(heading(page, 'Set up your workspace')).toBeVisible()

    const section = page.getByRole('region', { name: 'Pending invitations' })
    await expect(section).toBeVisible()
    await expect(section.getByText(session.invite.workspaceName, { exact: true })).toBeVisible()
    await expect(section.locator('.workspace-invite-meta')).toContainText(`Invited by ${session.invite.invitedBy}`)
    await expect(section.locator('.workspace-invite-meta')).toHaveText(/^Invited by .+ · .+ ago$/)
    await expect(section.locator('time')).toHaveAttribute('datetime', session.invite.invitedAt)

    await section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` }).click()
    await expect(page).toHaveURL(new RegExp(`/${session.invite.workspaceId}$`))
    await expect(page.getByRole('region', { name: 'Getting started' })).toBeVisible()
    await expect(page.getByText(/Workspace joined/)).toBeVisible()
  })

  test('opens the accepted workspace before the workspace list refreshes @regression', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'The delayed workspace list is injected into stack responses')
    await watchForPicker(page)
    const session = await openInvites(page, mode)
    const section = page.getByRole('region', { name: 'Pending invitations' })
    await expect(section).toBeVisible()
    // The first list request after Accept must already see the accepted workspace in the URL.
    let pathWhenListed = ''
    let accepting = false
    await page.route('**/workspace-members', async (route) => {
      if (accepting && !pathWhenListed && route.request().postDataJSON()?.action === 'list-workspaces') {
        pathWhenListed = new URL(page.url()).pathname
        await new Promise((resolve) => setTimeout(resolve, 800))
      }
      await route.continue()
    })
    accepting = true
    await section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` }).click()

    await expect(page).toHaveURL(new RegExp(`/${session.invite.workspaceId}$`))
    await expect(page.getByRole('region', { name: 'Getting started' })).toBeVisible()
    expect(pathWhenListed).toBe(`/${session.invite.workspaceId}`)
    expect(await pickerWasShown(page)).toBe(false)
  })

  test('a double click accepts once and shows no conflict @regression', async ({ page, mode }) => {
    const session = await openInvites(page, mode)
    const section = page.getByRole('region', { name: 'Pending invitations' })
    const accept = section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` })
    await expect(accept).toBeVisible()

    let acceptRequests = 0
    if (mode === 'stack') {
      await page.route('**/workspace-members', async (route) => {
        if (route.request().postDataJSON()?.action === 'accept-invite') acceptRequests++
        await route.continue()
      })
    }
    await accept.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); button.click() })

    await expect(page).toHaveURL(new RegExp(`/${session.invite.workspaceId}$`))
    await expect(page.getByText('You already belong to this workspace.', { exact: true })).toHaveCount(0)
    if (mode === 'stack') expect(acceptRequests).toBe(1)
  })

  test('an invitation with no known inviter hides that line @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'The stack always records the sending admin')
    const session = await openInvites(page, mode, { invitedBy: '' })
    const section = page.getByRole('region', { name: 'Pending invitations' })
    await expect(section.getByText(session.invite.workspaceName, { exact: true })).toBeVisible()
    await expect(section.getByText(/Invited by/)).toHaveCount(0)
    await expect(section.locator('.workspace-invite-meta')).toHaveText(/^Invited .+ ago$/)
    await expect(section.locator('time')).toBeVisible()
  })

  test('a failure to load invitations never blocks creating a workspace @regression', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'API failures are injected into stack responses')
    await openInvites(page, mode)
    await page.route('**/workspace-members', async (route) => {
      if (route.request().postDataJSON()?.action === 'list-invites') {
        await route.fulfill({ status: 500, json: { detail: 'Invitations are unavailable.' } })
        return
      }
      await route.continue()
    })
    await page.reload()
    const section = page.getByRole('region', { name: 'Pending invitations' })
    await expect(section.getByRole('alert')).toContainText('Couldn’t load invitations')
    await expect(heading(page, 'Set up your workspace')).toBeVisible()
    await createOption(page).click()
    await expect(page.getByLabel('Workspace name')).toBeVisible()
  })
})
