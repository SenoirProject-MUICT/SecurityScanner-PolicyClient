import { horizontalOverflow, openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const NAME = 'Access reviews every quarter'

test.describe('duplicate a policy on phones', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 390, height: 844 } })

  test('duplicates from the actions sheet and from the policy page @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Review access every quarter.' })
    await openPolicies(page, team)

    await page.getByRole('button', { name: `More actions for ${NAME}` }).click()
    await page.getByRole('button', { name: 'Duplicate as draft' }).click()
    const editor = page.getByRole('dialog', { name: 'Duplicate policy' })
    await expect(editor.getByLabel('Policy name')).toHaveValue(`Copy of ${NAME}`)
    await expect(editor.getByRole('button', { name: 'Save as draft' })).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(editor).toBeHidden()

    await page.goto(`/${team.workspaceId}/policies/${id}`)
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('button', { name: 'Duplicate as draft' }).click()
    await editor.getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByRole('heading', { name: `Copy of ${NAME}`, level: 1 })).toBeVisible()
  })

  test('gives a reviewer no way to duplicate @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('reviewer')
    await openPolicies(page, team)

    await page.getByRole('button', { name: `More actions for ${NAME}` }).click()
    await expect(page.getByRole('button', { name: 'Preview' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Duplicate as draft' })).toHaveCount(0)
  })
})
