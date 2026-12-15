import { heading, openPolicy, openSettings, reviewSwitch, turnOffDialog } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('turning review off with work waiting', () => {
  test('returns it to draft, keeps its history, and leaves published policies alone @smoke @regression', async ({ team }) => {
    const published = await team.createPolicy('admin', 'Published already')
    await team.setReview(true)
    const waiting = await team.createPolicy('admin', 'Waiting')
    const rejected = await team.createPolicy('admin', 'Turned down')
    await team.reject(rejected, 'Needs an owner.')

    const admin = await team.as('admin')
    await openSettings(admin, team)
    await reviewSwitch(admin).click()
    await turnOffDialog(admin).getByRole('button', { name: 'Turn off review' }).click()
    await expect(admin.getByText('2 policies returned to draft.')).toBeVisible()

    await expect.poll(async () => (await team.policy('Waiting'))?.status).toBe('draft')
    await expect.poll(async () => (await team.policy('Turned down'))?.status).toBe('draft')
    await expect.poll(async () => (await team.policy('Published already'))?.status).toBe('active')
    expect((await team.history(waiting)).at(-1)).toBe('returned_to_draft')
    expect((await team.history(published)).includes('returned_to_draft')).toBe(false)

    const member = await team.as('member')
    await openPolicy(member, team, rejected)
    await expect(heading(member, 'Draft: not published')).toBeVisible()
    await expect(member.getByText('moved the policy back to draft')).toBeVisible()
    await expect(member.getByText('Needs an owner.')).toBeVisible()
    await expect(member.getByRole('button', { name: /Resubmit|Approve|Reject/ })).toHaveCount(0)
  })
})
