import { expect, test } from '../support/fixtures'
import { labelRow, nameField, openLabels, rowMenu } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('Renaming a label', () => {
  test('renames from the row menu and updates the policies that use it @smoke', async ({ page }) => {
    await openLabels(page)
    await rowMenu(page, 'Security').click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    await expect(nameField(page)).toBeFocused()
    await expect(page.getByText('Also renames it on 2 policies.')).toBeVisible()
    await nameField(page).fill('AppSec')
    await nameField(page).press('Enter')
    await expect(labelRow(page, 'AppSec')).toContainText('2 policies')
    await expect(page.getByRole('button', { name: 'Rename AppSec' })).toBeFocused()
  })

  test('forgets an abandoned edit @regression', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', { name: 'Rename Security' }).click()
    await nameField(page).fill('S')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Rename Security' }).click()
    await expect(nameField(page)).toHaveValue('Security')
  })

  test('refuses another label’s name instead of merging the two @regression', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', { name: 'Rename Security' }).click()
    await nameField(page).fill('compliance')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('alert')).toHaveText('A label with this name already exists.')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(labelRow(page, 'Security')).toContainText('2 policies')
  })

  test('keeps the form and the reason when saving a policy-only label fails @regression', async ({ page }) => {
    const { longName } = await openLabels(page)
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'policy-desk.policies.v2') throw new Error('Quota exceeded')
        setItem.call(this, key, value)
      }
    })
    await page.getByRole('button', { name: `Rename ${longName}` }).click()
    await nameField(page).fill('retention')
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toHaveText('Could not update policies that use this label. Try again.')
    await expect(nameField(page)).toHaveValue('retention')
  })

  test('opening and cancelling does not add a policy-only label to the library @regression', async ({ page }) => {
    const { longName } = await openLabels(page)
    await page.getByRole('button', { name: `Rename ${longName}` }).click()
    await nameField(page).press('Escape')
    await expect(labelRow(page, longName)).toContainText('Added on a policy')
  })
})

test.describe('Row menu', () => {
  test('opens on right-click and closes on Escape @regression', async ({ page }) => {
    await openLabels(page)
    await labelRow(page, 'Security').click({ button: 'right', position: { x: 400, y: 20 } })
    await expect(page.getByRole('menuitem', { name: 'View 2 policies' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('browses the policies that carry the label, from the count @smoke', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', { name: '2 policies labelled Security' }).press('Enter')
    await expect(page).toHaveURL(/\/policies\?label=Security$/)
  })
})
