import { expect, test } from '../support/fixtures'
import { labelRow, nameField, openLabels } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('Creating a label', () => {
  test('adds a row from the New label button, with no form until then @smoke', async ({ page }) => {
    await openLabels(page)
    await expect(nameField(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'New label' }).click()
    await expect(nameField(page)).toBeFocused()
    await nameField(page).fill('  Privacy  ')
    await nameField(page).press('Enter')
    await expect(labelRow(page, 'Privacy')).toContainText('No policies')
    await expect(page.getByRole('button', { name: 'Rename Privacy' })).toBeFocused()
    await expect(nameField(page)).toHaveCount(0)
  })

  test('refuses a name already in the library and keeps what was typed @regression', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', { name: 'New label' }).click()
    await nameField(page).fill('security')
    await page.getByRole('button', { name: 'Create label' }).click()
    await expect(page.getByRole('alert')).toHaveText('A label with this name already exists.')
    await expect(nameField(page)).toHaveValue('security')
  })

  test('closes on Escape and returns focus to New label @a11y', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', { name: 'New label' }).click()
    await nameField(page).press('Escape')
    await expect(nameField(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New label' })).toBeFocused()
  })
})
