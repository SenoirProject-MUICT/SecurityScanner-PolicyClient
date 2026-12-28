import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy, statusBar } from '../support/policy-detail'

test.describe('policy detail status bar', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Seeds dates and statuses in the mock client’s own storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('an active policy says it applies, and the switch is the only control @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Running', 'publish')
    await team.setReview(false)
    const page = await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 2, name: 'Applies to AI checks' })).toBeVisible()
    await expect(statusBar(page)).toContainText('Version 1 is approved. It applies until someone turns it off.')
    await expect(statusBar(page).getByRole('switch', { name: 'Applies to AI checks' })).toBeChecked()
    await expect(statusBar(page).getByRole('button')).toHaveCount(0)
  })

  test('a scheduled policy names its start date @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Soon', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { status: 'active', effectiveFrom: '2099-03-04', effectiveUntil: null })
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 2, name: 'Scheduled to start on Mar 4, 2099' })).toBeVisible()
    await expect(statusBar(page)).toContainText('It applies from Mar 4, 2099, with no end date. Turn it off to stop it starting.')
  })

  test('an ended policy offers Edit dates and no switch @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Over', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { status: 'active', effectiveFrom: null, effectiveUntil: '2000-01-02' })
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 2, name: 'Ended on Jan 2, 2000' })).toBeVisible()
    const spine = page.getByRole('complementary', { name: 'Lifecycle' })
    await expect(spine.getByRole('button', { name: 'Edit dates' })).toBeVisible()
    await expect(spine.getByRole('switch', { name: 'Applies to AI checks' })).toHaveCount(0)
  })

  test('turning a policy off and on updates the bar and keeps focus on the switch @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Toggled', 'publish')
    await team.setReview(false)
    const page = await team.as('admin')
    await openPolicy(page, team, id)
    const toggle = statusBar(page).getByRole('switch', { name: 'Applies to AI checks' })
    await toggle.click()
    await expect(page.getByRole('heading', { level: 2, name: 'Turned off' })).toBeVisible()
    await expect(statusBar(page)).toContainText('It doesn’t apply to AI checks.')
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeFocused()
    await toggle.press('Space')
    await expect(page.getByRole('heading', { level: 2, name: 'Applies to AI checks' })).toBeVisible()
  })

  test('a draft with review on offers Submit for approval only @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('admin', 'Drafty', 'draft')
    const page = await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 2, name: 'Draft: not submitted' })).toBeVisible()
    const spine = page.getByRole('complementary', { name: 'Lifecycle' })
    await expect(spine.getByRole('button', { name: 'Submit for approval' })).toBeVisible()
  })

  test('a pending policy asks the other admin to Approve or Reject @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('security_admin', 'Waiting', 'publish')
    const page = await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 2, name: 'Waiting for your approval' })).toBeVisible()
    const spine = page.getByRole('complementary', { name: 'Lifecycle' })
    await expect(spine.getByRole('button', { name: 'Reject…' })).toBeVisible()
    await expect(spine.getByRole('button', { name: 'Approve v1' })).toBeVisible()
  })

  test('a rejected policy shows the reviewer’s note once and offers Resubmit @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('security_admin', 'Weak', 'publish')
    await team.reject(id, 'Needs an owner.')
    const page = await team.as('security_admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 2, name: 'Changes requested' })).toBeVisible()
    const spine = page.getByRole('complementary', { name: 'Lifecycle' })
    await expect(spine.getByRole('button', { name: 'Resubmit…' })).toBeVisible()
    await expect(page.getByText('Needs an owner.')).toHaveCount(1)
    await expect(spine).toContainText('Needs an owner.')
  })
})
