import { heading, openNewPolicy, openPolicy } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'

test.beforeEach(async ({ team }) => {
  await team.setReview(true)
  // Reviewers are strictly read-only: the writer persona is a security admin.
  await team.promoteMember()
})

const status = (team: Team, name: string) => async () => (await team.policy(name))?.status

test.describe('submit and decide', () => {
  test('a security admin submits and the owner approves @smoke', async ({ team }) => {
    const member = await team.as('member')
    const dialog = await openNewPolicy(member, team, 'Reviewed')
    await dialog.getByRole('button', { name: 'Submit for approval' }).click()
    await expect(heading(member, 'Waiting for another admin')).toBeVisible()
    await expect(member.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await expect.poll(status(team, 'Reviewed')).toBe('pending')

    const admin = await team.as('admin')
    const { id } = (await team.policy('Reviewed'))!
    await openPolicy(admin, team, id)
    await admin.getByRole('button', { name: 'Approve' }).click()
    await admin.getByRole('dialog', { name: 'Approve this policy' }).getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(heading(admin, 'Applies to AI checks')).toBeVisible()
    await expect.poll(status(team, 'Reviewed')).toBe('active')
    await expect.poll(() => team.history(id)).toEqual(['submitted', 'approved'])
  })

  test('rejecting needs a reason, which the author then sees @regression', async ({ team }) => {
    const id = await team.createPolicy('member', 'Weak')
    const admin = await team.as('admin')
    await openPolicy(admin, team, id)
    await admin.getByRole('button', { name: 'Reject' }).click()
    const dialog = admin.getByRole('dialog', { name: 'Reject this policy' })
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(dialog.getByText('Explain why so the author can fix it.')).toBeVisible()
    await dialog.getByLabel(/Reason/).fill('Needs an owner.')
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(heading(admin, 'Changes requested')).toBeVisible()

    const member = await team.as('member')
    await openPolicy(member, team, id)
    await expect(member.getByRole('complementary', { name: 'Lifecycle' })).toContainText('Needs an owner.')
    await expect(member.getByRole('button', { name: 'Resubmit' })).toBeVisible()
  })
})

test.describe('separation of duties', () => {
  test('with two writers, the submitter cannot approve their own policy @regression', async ({ team }) => {
    const id = await team.createPolicy('member', 'Own work')
    const submitter = await team.as('member')
    await openPolicy(submitter, team, id)
    await expect(submitter.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await expect(submitter.getByText('another security admin or the owner needs to approve it')).toBeVisible()

    const other = await team.as('admin')
    await openPolicy(other, team, id)
    await expect(other.getByRole('button', { name: 'Approve' })).toBeEnabled()
  })
})

test.describe('policies published while review was off', () => {
  test('stay active and say they were not reviewed @regression', async ({ team }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Earlier')
    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(heading(page, 'Applies to AI checks')).toBeVisible()
    await team.setReview(true)
    await page.reload()
    await expect(heading(page, 'Applies to AI checks')).toBeVisible()
    await expect(page.getByText('while policy review was off')).toBeVisible()
    await expect.poll(status(team, 'Earlier')).toBe('active')
  })
})
