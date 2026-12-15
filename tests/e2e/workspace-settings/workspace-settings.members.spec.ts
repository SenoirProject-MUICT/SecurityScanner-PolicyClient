import { expect, test } from '../support/fixtures'
import { sectionLink, settingsPath } from './support'

test.describe('Team lives in Members', () => {
  test('/team redirects to Members @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/team`)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/workspace-management\\?section=members$`))
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Workspace members' }).getByRole('listitem').first()).toBeVisible()
  })

  test('people, role labels and join codes are all in the section @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'members'))
    await expect(page.getByRole('heading', { level: 2, name: 'People' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Join codes' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Join codes/ })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Workspace members' })).toContainText('Owner')
    await expect(page.getByRole('list', { name: 'Workspace members' })).toContainText('Security admin')
    await expect(page.getByRole('list', { name: 'Workspace members' })).toContainText('Reviewer')
  })

  test('?invite=1 opens the invite dialog once and leaves the address clean @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`${settingsPath(team.workspaceId, 'members')}&invite=1`)
    await expect(page.getByRole('dialog', { name: 'Invite a member' })).toBeVisible()
    await expect(page).toHaveURL(/section=members$/)
    await page.keyboard.press('Escape')
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('the Invite people button opens the dialog @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'general'))
    await sectionLink(page, 'Members').click()
    await page.getByRole('button', { name: 'Invite people' }).click()
    await expect(page.getByRole('dialog', { name: 'Invite a member' })).toBeVisible()
  })
})
