import { expect, test } from '../support/fixtures'
import { editButton, labelHeading, labelRow, nameField, openLabel, openLabels, searchField } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('Renaming a label', () => {
  test('renames from Edit and updates the policies that use it @smoke', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await editButton(page).click()
    await expect(labelHeading(page, 'Edit label')).toBeVisible()
    await expect(nameField(page)).toBeFocused()
    await expect(page.getByText('A new name shows on all 2 policies. Approved policies stay approved.')).toBeVisible()
    await nameField(page).fill('AppSec')
    await nameField(page).press('Enter')
    await expect(labelRow(page, 'AppSec')).toContainText('2 policies')
    await expect(openLabel(page, 'AppSec')).toContainText('2 policies')
    await expect(editButton(page)).toBeFocused()
    await expect(page.getByText('Label saved.')).toBeVisible()
    await expect(page).toHaveURL(/\?label=label-1$/)
  })

  test('forgets an abandoned edit @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await editButton(page).click()
    await nameField(page).fill('S')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(editButton(page)).toBeFocused()
    await editButton(page).click()
    await expect(nameField(page)).toHaveValue('Security')
  })

  test('cancelling while the search hides the label leaves focus in the search @a11y', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await editButton(page).click()
    await searchField(page).fill('comp')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(searchField(page)).toBeFocused()

    await searchField(page).fill('')
    await expect(openLabel(page, 'Security')).toBeVisible()
    await expect(searchField(page)).toBeFocused()
  })

  test('refuses another label’s name instead of merging the two @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await editButton(page).click()
    await nameField(page).fill('compliance')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('alert')).toContainText('“Compliance” already exists.')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(labelRow(page, 'Security')).toContainText('2 policies')
  })

  test('keeps the form and the reason when saving a policy-only label fails @regression', async ({ page }) => {
    const { longName } = await openLabels(page)
    await labelRow(page, longName).click()
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'policy-desk.policies.v2') throw new Error('Quota exceeded')
        setItem.call(this, key, value)
      }
    })
    await editButton(page).click()
    await nameField(page).fill('retention')
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toHaveText('The label wasn’t saved. Check your connection, then try again.')
    await expect(nameField(page)).toHaveValue('retention')
  })

  test('keeps a policy-only label open after renaming it @regression', async ({ page }) => {
    const { longName } = await openLabels(page)
    await labelRow(page, longName).click()
    await editButton(page).click()
    await nameField(page).fill('Retention')
    await nameField(page).press('Enter')
    await expect(openLabel(page, 'Retention')).toContainText('Created by Alex Admin')
    await expect(labelRow(page, 'Retention')).toHaveAttribute('aria-current', 'true')
  })

  test('opening and cancelling does not add a policy-only label to the library @regression', async ({ page }) => {
    const { longName } = await openLabels(page)
    await labelRow(page, longName).click()
    await editButton(page).click()
    await nameField(page).press('Escape')
    await expect(openLabel(page, longName)).toContainText('Added on a policy')
  })
})

test.describe('Row menu', () => {
  test('opens on right-click and closes on Escape @regression', async ({ page }) => {
    await openLabels(page)
    await labelRow(page, 'Security').click({ button: 'right' })
    await expect(page.getByRole('menuitem')).toHaveText([/^Edit/, 'Merge into another label…', 'Show in Policies', /^Delete label…/])
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('E in the menu edits that row’s label @regression', async ({ page }) => {
    await openLabels(page)
    await labelRow(page, 'Security').click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible()
    await page.keyboard.press('e')
    await expect(nameField(page)).toBeFocused()
    await expect(nameField(page)).toHaveValue('Security')
  })
})
