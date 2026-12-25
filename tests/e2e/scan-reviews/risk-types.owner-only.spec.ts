import { expect, test } from '../support/fixtures'
import { openSecurityReviews } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample data.')

test.describe('Risk types', () => {
  test('the owner adds and removes a type, and removed types stay listed @smoke', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await page.getByRole('link', { name: 'Manage risk types' }).click()
    const list = page.getByRole('list', { name: 'Risk types' })
    await expect(list.getByRole('listitem')).toHaveCount(17)
    await expect(list).toContainText('Uses legitimate tools in unsafe or unintended ways')

    await page.getByRole('button', { name: 'Add risk type', exact: true }).click()
    const add = page.getByRole('dialog', { name: 'Add a risk type' })
    await add.getByRole('button', { name: 'Add risk type' }).click()
    await expect(add.getByRole('alert')).toContainText('name and a one-line definition')
    await add.getByLabel('Name').fill('Licence violation')
    await add.getByLabel('One-line definition').fill('Copies code that its licence does not allow.')
    await add.getByRole('button', { name: 'Add risk type' }).click()
    await expect(list.getByRole('listitem')).toHaveCount(18)

    await page.getByRole('button', { name: 'Remove Licence violation' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
    await expect(list.getByRole('listitem')).toHaveCount(17)
    await expect(page.getByRole('region', { name: 'Removed risk types' })).toContainText('Licence violation')
  })

  test('a security admin can read the list but not change it @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    await page.goto(`/${team.workspaceId}/security-reviews/risk-types`)
    await expect(page.getByRole('list', { name: 'Risk types' }).getByRole('listitem')).toHaveCount(17)
    await expect(page.getByRole('button', { name: 'Add risk type' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0)
    await expect(page.getByText('Only the workspace owner can change it.')).toBeVisible()
  })
})
