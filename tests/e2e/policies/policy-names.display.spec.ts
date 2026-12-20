import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

test('capitalizes policy names in the library and detail while preserving the editable name @regression', async ({ mode, team }) => {
  test.skip(mode !== 'mock', 'Seeds related policies directly in mock storage')

  const storedName = 'test policies'
  const displayName = 'Test policies'
  const policyId = await team.createPolicy('admin', storedName, 'draft')
  const relatedId = await team.createPolicy('admin', 'require SQL params', 'draft')
  const page = await team.as('admin')
  await setMockPolicy(page, policyId, { labels: ['backend'] })
  await setMockPolicy(page, relatedId, { labels: ['backend'] })
  await openPolicies(page, team)

  const entry = page.getByRole('link', { name: displayName, exact: true })
  await expect(entry).toBeVisible()
  await expect(entry).toContainText(displayName)
  await entry.click()

  await expect(page.getByRole('heading', { level: 1, name: displayName, exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'breadcrumb' })).toContainText(displayName)
  await expect(page.getByRole('region', { name: 'Shares a label with' })
    .getByRole('link', { name: 'Require SQL params', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Update policy' })
  await expect(editor.getByRole('textbox', { name: 'Policy name' })).toHaveValue(storedName)
  await editor.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'More actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Remove policy…' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Remove this policy?' })).toContainText(`“${storedName}”`)
})
