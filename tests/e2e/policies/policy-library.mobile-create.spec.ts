import { expect, test } from '../support/fixtures'

const phones = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
  { width: 320, height: 568 },
]

test('on a phone, New policy stays in the library header once the workspace has policies @mobile @regression', async ({ page, team }) => {
  await team.createPolicy('member', 'Existing policy', 'draft')
  await team.as('admin')

  for (const viewport of phones) {
    await page.setViewportSize(viewport)
    await page.goto(`/${team.workspaceId}/policies`)
    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
    await expect(page.getByRole('link').filter({ hasText: 'Existing policy' })).toBeVisible()

    const newPolicy = page.getByRole('main').getByRole('button', { name: 'New policy' })
    await expect(newPolicy, `${viewport.width}x${viewport.height}`).toBeVisible()
    await newPolicy.click()
    await expect(page.getByRole('dialog', { name: 'Create a policy' })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Create a policy' }).getByLabel('Policy name')).toBeVisible()
  }
})
