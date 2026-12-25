import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { labelHeading, labelRow, moreActions, openLabel, openLabels } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

async function chooseDelete(page: Page, name: string) {
  await labelRow(page, name).click()
  await moreActions(page, name).click()
  await page.getByRole('menuitem', { name: 'Delete label…' }).click()
}

test.describe('Deleting a label', () => {
  test('asks first, deletes an unused label and moves to the next one @smoke', async ({ page }) => {
    const { longName } = await openLabels(page)
    await chooseDelete(page, 'Compliance')
    const dialog = page.getByRole('alertdialog', { name: 'Delete “Compliance”?' })
    await expect(dialog).toContainText('No policies use it. You can’t undo this.')
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(labelRow(page, 'Compliance')).toHaveCount(0)
    await expect(labelHeading(page, longName)).toBeFocused()
    await expect(page.getByText('“Compliance” deleted.')).toBeVisible()
  })

  test('keeps the label on Cancel and returns focus to the menu button @a11y', async ({ page }) => {
    await openLabels(page)
    await chooseDelete(page, 'Compliance')
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(moreActions(page, 'Compliance')).toBeFocused()
  })

  test('returns focus to the row that opened it by right-click @a11y', async ({ page }) => {
    await openLabels(page)
    await labelRow(page, 'Compliance').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(labelRow(page, 'Compliance')).toBeFocused()
  })

  test('deleting another label by right-click keeps the open one @regression', async ({ page }) => {
    await openLabels(page, { labels: ['Archive', 'Compliance', 'Security'], query: '?label=label-2' })
    await labelRow(page, 'Archive').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete label' }).click()
    await expect(labelRow(page, 'Archive')).toHaveCount(0)
    await expect(labelRow(page, 'Compliance')).toBeFocused()
    await expect(openLabel(page, 'Security')).toBeVisible()
  })

  test('explains why a label in use stays, and links to its policies @regression', async ({ page }) => {
    await openLabels(page)
    await chooseDelete(page, 'Security')
    const dialog = page.getByRole('alertdialog', { name: '“Security” is used by 2 policies' })
    await expect(dialog.getByRole('button', { name: 'Delete label' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'View 2 policies' }).click()
    await expect(page).toHaveURL(/\/policies\?label=Security$/)
  })
})
