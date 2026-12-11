import { expect, test } from '../support/fixtures'

test.describe('policy assistant draft validation', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('enforces the 3-character minimum policy name before saving @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/assistant`)

    await page.getByLabel('Describe the policy you need').fill('Require peer review for all production database migrations.')
    await page.getByRole('button', { name: 'Generate policy draft' }).click()

    const nameInput = page.getByLabel('Policy name')
    const addButton = page.getByRole('button', { name: 'Add to policies' })
    await expect(nameInput).toBeVisible()
    await expect(addButton).toBeEnabled()

    await nameInput.fill('ab')
    await expect(page.getByText('Use at least 3 characters for the policy name.')).toBeVisible()
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true')
    await expect(addButton).toBeDisabled()

    await nameInput.fill('abc')
    await expect(page.getByText('Use at least 3 characters for the policy name.')).toHaveCount(0)
    await expect(addButton).toBeEnabled()

    await addButton.click()
    await expect(page.getByText('Added to your policy library.')).toBeVisible()
  })
})
