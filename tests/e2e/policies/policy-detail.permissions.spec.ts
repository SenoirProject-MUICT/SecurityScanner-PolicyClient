import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { statusBar } from '../support/policy-detail'

test.describe('policy detail roles', () => {
  test('a reviewer can read the policy and copy its link, and nothing else @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('admin', 'Read only', 'publish')
    const page = await team.as('reviewer')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Read only' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
    await expect(statusBar(page).getByRole('button')).toHaveCount(0)
    await expect(statusBar(page).getByRole('switch')).toHaveCount(0)
    await page.getByRole('button', { name: 'More actions' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Copy link', 'Copy policy ID'])
  })

  test('a security admin sees Edit, the status controls and Remove @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('admin', 'Writable', 'publish')
    const page = await team.as('security_admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
    const spine = page.getByRole('complementary', { name: 'Lifecycle' })
    await expect(spine.getByRole('button', { name: 'Approve v1' })).toBeVisible()
    await expect(spine.getByRole('button', { name: 'Reject…' })).toBeVisible()
    await page.getByRole('button', { name: 'More actions' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Copy link', 'Copy policy ID', 'Duplicate as draft', 'Remove policy…'])
  })

  test('the owner can remove a policy from the More menu @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'To remove', 'draft')
    const page = await team.as('owner')
    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove policy…' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Remove this policy?' })
    await expect(dialog).toContainText('“To remove” will be removed from your library. This can’t be undone.')
    await dialog.getByRole('button', { name: 'Remove policy' }).click()
    await expect(page).toHaveURL(/\/policies$/)
  })
})
