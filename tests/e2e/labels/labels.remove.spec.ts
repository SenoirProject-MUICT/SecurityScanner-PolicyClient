import { expect, test } from '../support/fixtures'
import { labelRow, openLabels, rowMenu } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

async function chooseRemove(page: Parameters<typeof rowMenu>[0], name: string) {
  await rowMenu(page, name).click()
  await page.getByRole('menuitem', { name: 'Remove label…' }).click()
}

test.describe('Removing a label', () => {
  test('asks first, then removes an unused label @smoke', async ({ page }) => {
    await openLabels(page)
    await chooseRemove(page, 'Compliance')
    const dialog = page.getByRole('alertdialog', { name: 'Remove “Compliance”?' })
    await dialog.getByRole('button', { name: 'Remove label' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(labelRow(page, 'Compliance')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New label' })).toBeFocused()
  })

  test('keeps the label on Cancel and returns focus to its menu @a11y', async ({ page }) => {
    await openLabels(page)
    await chooseRemove(page, 'Compliance')
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(rowMenu(page, 'Compliance')).toBeFocused()
  })

  test('explains why a label in use stays, and links to its policies @regression', async ({ page }) => {
    await openLabels(page)
    await chooseRemove(page, 'Security')
    const dialog = page.getByRole('alertdialog', { name: '“Security” is used by 2 policies' })
    await expect(dialog.getByRole('button', { name: 'Remove label' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'View 2 policies' }).click()
    await expect(page).toHaveURL(/\/policies\?label=Security$/)
  })
})
