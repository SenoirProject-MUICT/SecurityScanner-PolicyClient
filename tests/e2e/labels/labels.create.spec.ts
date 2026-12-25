import { expect, test } from '../support/fixtures'
import { labelHeading, labelRow, nameField, openLabels, searchField } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

const newLabel = { name: 'New label' }

test.describe('Creating a label', () => {
  test('writes it on the right and opens it, with no form until asked @smoke', async ({ page }) => {
    await openLabels(page)
    await expect(nameField(page)).toHaveCount(0)
    await searchField(page).fill('secu')
    await page.getByRole('button', newLabel).click()
    await expect(labelHeading(page, 'New label')).toBeVisible()
    await expect(nameField(page)).toBeFocused()
    await nameField(page).fill('  Privacy  ')
    await nameField(page).press('Enter')

    await expect(labelHeading(page, 'Privacy')).toBeFocused()
    await expect(labelRow(page, 'Privacy')).toContainText('Unused')
    await expect(labelRow(page, 'Privacy')).toHaveAttribute('aria-current', 'true')
    await expect(page.getByText('“Privacy” created.')).toBeVisible()
    await expect(searchField(page)).toHaveValue('')
    await expect(nameField(page)).toHaveCount(0)
  })

  test('refuses a name already in the library and keeps what was typed @regression', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', newLabel).click()
    await nameField(page).fill('security')
    await page.getByRole('button', { name: 'Create label' }).click()
    await expect(page.getByRole('alert')).toHaveText('A label with this name already exists.')
    await expect(nameField(page)).toHaveValue('security')
  })

  test('a save that finishes after leaving the page leaves the next page’s address alone @regression', async ({ page }) => {
    const { workspaceId } = await openLabels(page)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:labels-create', '3000'))
    await page.getByRole('button', newLabel).click()
    await nameField(page).fill('Privacy')
    await nameField(page).press('Enter')
    await page.getByRole('link', { name: 'Policies', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))

    await expect(page.getByText('“Privacy” created.')).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
  })

  test('a save that finishes while Settings is open leaves it open @regression', async ({ page }) => {
    await openLabels(page)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:labels-create', '3000'))
    await page.getByRole('button', newLabel).click()
    await nameField(page).fill('Privacy')
    await nameField(page).press('Enter')
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page).toHaveURL(/[?&]settings=/)

    await expect(page.getByText('“Privacy” created.')).toBeVisible()
    await expect(page).toHaveURL(/[?&]label=/)
    await expect(page).toHaveURL(/[?&]settings=/)
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  })

  test('closes on Escape and returns focus to New label @a11y', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', newLabel).click()
    await nameField(page).press('Escape')
    await expect(nameField(page)).toHaveCount(0)
    await expect(page.getByRole('button', newLabel)).toBeFocused()
  })
})
