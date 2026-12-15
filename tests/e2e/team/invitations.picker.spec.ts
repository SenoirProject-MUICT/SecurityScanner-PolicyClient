import { test } from '../support/fixtures'
import { expect } from '../support/fixtures'
import { openInvites } from '../support/invitations'
import { heading } from '../support/onboarding'

test.describe.configure({ timeout: 120_000 })

test('a user with a workspace notices a pending invitation in the workspace menu and accepts it @smoke', async ({ page, mode }) => {
  const session = await openInvites(page, mode, { ownWorkspace: true })
  const menuButton = page.getByRole('button', { name: /^Workspace menu/ })
  await expect(menuButton).toBeVisible()
  await expect(menuButton).toHaveAttribute('aria-label', /, 1 pending invitation/)
  await expect(menuButton.locator('.shell-invite-pill')).toHaveText('1')
  await menuButton.click()

  const entry = page.getByRole('menuitem', { name: /^Invitations/ })
  await expect(entry).toBeVisible()
  await expect(entry).toContainText('1')
  await entry.click()

  await expect(heading(page, 'Workspaces')).toBeVisible()
  const section = page.getByRole('region', { name: 'Pending invitations' })
  await expect(section.getByText(session.invite.workspaceName, { exact: true })).toBeVisible()
  await section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` }).click()

  await expect(page).toHaveURL(new RegExp(`/${session.invite.workspaceId}$`))
  await expect(page.getByRole('region', { name: 'Getting started' })).toBeVisible()
})

test('an invitation accepted elsewhere reports it and refreshes both lists @regression', async ({ page, mode }) => {
  const session = await openInvites(page, mode, { ownWorkspace: true })
  await page.goto('/')
  await expect(heading(page, 'Workspaces')).toBeVisible()
  const section = page.getByRole('region', { name: 'Pending invitations' })
  await expect(section.getByText(session.invite.workspaceName, { exact: true })).toBeVisible()

  await session.acceptElsewhere()
  await section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` }).click()

  await expect(section.getByRole('alert')).toContainText('You already belong to this workspace.')
  await expect(section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` })).toHaveCount(0)
  await expect(page.getByRole('table', { name: 'Your workspaces' }).getByRole('row').filter({ hasText: session.invite.workspaceName })).toBeVisible()
})

test('invitation actions stay tappable and inside a phone viewport @mobile', async ({ page, mode }) => {
  const session = await openInvites(page, mode, { ownWorkspace: true })
  await page.goto('/')
  const section = page.getByRole('region', { name: 'Pending invitations' })
  const accept = section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` })
  const decline = section.getByRole('button', { name: `Decline invitation to ${session.invite.workspaceName}` })
  await expect(accept).toBeVisible()
  await expect(decline).toBeVisible()
  for (const button of [accept, decline]) await expect(button).toHaveCSS('min-height', '44px')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
