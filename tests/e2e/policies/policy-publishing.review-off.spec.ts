import { editSummary, heading, horizontalOverflow, openNewPolicy, openPolicy } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'

const state = (team: Team, name: string) => async () => {
  const policy = await team.policy(name)
  return policy && `${policy.status} v${policy.version}`
}

test.describe('saving publishes', () => {
  test('an admin publishes directly with no approval step @smoke', async ({ team }) => {
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Direct')
    await expect(dialog.getByRole('button', { name: 'Submit for approval' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(heading(page, 'Applies to AI checks')).toBeVisible()
    await expect(page.getByRole('button', { name: /Submit for approval|Approve|Reject/ })).toHaveCount(0)
    await expect.poll(state(team, 'Direct')).toBe('active v1')
  })

  test('a draft can be published later, and focus stays on the card @a11y', async ({ team }) => {
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Later')
    await dialog.getByRole('button', { name: 'Save as draft' }).click()
    await expect(heading(page, 'Draft: not published')).toBeVisible()
    await expect.poll(state(team, 'Later')).toBe('draft v1')
    await page.getByRole('button', { name: 'Publish', exact: true }).press('Enter')
    await expect(heading(page, 'Applies to AI checks')).toBeVisible()
    await expect(page.locator('#policy-status')).toBeFocused()
    await expect.poll(state(team, 'Later')).toBe('active v1')
  })
})

test.describe('editing a published policy', () => {
  test('it stays active, with no way back to draft @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Live')
    const page = await team.as('admin')
    await openPolicy(page, team, id)
    const dialog = await editSummary(page, 'Edited while review is off.')
    await expect(dialog.getByRole('button', { name: 'Save as draft' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(state(team, 'Live')).toBe('active v2')
  })

  test('a turned-off policy stays off, and only a writer has the switch @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Switched')
    const admin = await team.as('admin')
    await openPolicy(admin, team, id)
    await admin.getByRole('switch', { name: 'Applies to AI checks' }).click()
    await expect(admin.getByRole('switch', { name: 'Applies to AI checks' })).not.toBeChecked()
    await expect(heading(admin, 'Turned off')).toBeVisible()

    // A reviewer is strictly read-only: no switch.
    const member = await team.as('member')
    await openPolicy(member, team, id)
    await expect(member.getByText('It doesn’t apply to AI checks.')).toBeVisible()
    await expect(member.getByRole('switch')).toHaveCount(0)

    // The reviewer's page has no Edit button at all, so the owner opens their own view to edit.
    await team.as('admin')
    await openPolicy(admin, team, id)
    const dialog = await editSummary(admin, 'Edited while turned off.')
    await expect(dialog).toContainText('Saving keeps it off until an admin turns it on.')
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(state(team, 'Switched')).toBe('inactive v2')
  })
})

test.describe('approval UI is hidden', () => {
  test('no pending banner, chart entry, or status filter @regression', async ({ team }) => {
    await team.createPolicy('admin', 'One', 'draft')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    const legend = page.locator('.ov-policies .chart-parts')
    await expect(legend.getByText('Draft')).toBeVisible()
    await expect(legend.getByText(/Waiting for approval|Sent back|Pending|Rejected/)).toHaveCount(0)
    await expect(page.getByText(/waiting for approval/i)).toHaveCount(0)

    await page.goto(`/${team.workspaceId}/policies?status=pending`)
    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter' })
    await expect(sheet.getByRole('radio', { name: /Draft/ })).toBeVisible()
    await expect(sheet.getByRole('radio', { name: /Waiting|Sent back/ })).toHaveCount(0)
  })
})

test.describe('small screens', () => {
  test('the editor’s publish and draft buttons fit at 360px @mobile', async ({ team }) => {
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Phone')
    await expect(dialog.getByRole('button', { name: 'Publish policy' })).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Save as draft' })).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
