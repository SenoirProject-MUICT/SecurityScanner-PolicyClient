import { expect, test } from '../support/fixtures'
import { joinCodesPanel, joinCodesButton, openTeam } from '../support/team-page'

/** Invitations and join codes make Reviewers; only the owner ever changes a role. */
test.describe('invites and join codes create Reviewers', () => {
  test('the invite dialog says the person joins as a Reviewer, and offers no role choice @regression', async ({ team }) => {
    const page = await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()
    const dialog = page.getByRole('dialog', { name: 'Invite a member' })

    await expect(dialog).toContainText('as a Reviewer. You can change their role later.')
    await expect(dialog).toContainText('Only this address can use the invitation.')
    await expect(dialog.getByRole('combobox')).toHaveCount(0)
  })

  test('join codes say anyone with one joins as a Reviewer @regression', async ({ team }) => {
    const page = await openTeam(team)
    await joinCodesButton(page).click()

    const panel = joinCodesPanel(page)
    await expect(panel).toBeVisible()
    await expect(panel).toContainText('Anyone with an active code can join as a Reviewer until it expires.')
  })
})
