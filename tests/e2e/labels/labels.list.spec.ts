import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { labelRow, openLabels, rowMenu } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('Label list', () => {
  test('is a table with named columns @a11y', async ({ page }) => {
    await openLabels(page)
    const table = page.getByRole('table', { name: 'Labels' })
    await expect(table.getByRole('columnheader')).toHaveText(['Label', 'Policies', 'Created by', 'Actions'])
    await expect(table.getByRole('row')).toHaveCount(4)
  })

  test('filters by name and recovers from no match @regression', async ({ page }) => {
    await openLabels(page)
    const filter = page.getByRole('searchbox', { name: 'Filter labels' })
    await filter.fill('secu')
    await expect(page.getByRole('table', { name: 'Labels' }).getByRole('row')).toHaveCount(2)
    await filter.fill('infra')
    await expect(page.getByText('No labels match “infra”')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).last().click()
    await expect(labelRow(page, 'Compliance')).toBeVisible()
  })

  test('fits a phone with a long name and full-size targets @mobile @a11y', async ({ page }) => {
    const { longName } = await openLabels(page)
    await expect(labelRow(page, longName)).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    const box = await rowMenu(page, longName).boundingBox()
    expect(box!.width).toBeGreaterThanOrEqual(44)
    expect(box!.height).toBeGreaterThanOrEqual(44)
    await expect(labelRow(page, longName)).toContainText('1 policy')
  })
})
