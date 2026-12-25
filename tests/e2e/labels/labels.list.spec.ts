import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { labelItems, labelRow, openLabel, openLabels, searchField } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('Label list', () => {
  test('lists every label with its policy count and opens the first @smoke', async ({ page }) => {
    const { longName } = await openLabels(page)
    await expect(labelItems(page)).toHaveText([/Compliance.*Unused/, new RegExp(`${longName}.*1 policy`), /Security.*2 policies/])
    await expect(labelRow(page, 'Compliance')).toHaveAttribute('aria-current', 'true')
    await expect(openLabel(page, 'Compliance')).toBeVisible()
  })

  test('searches by name and recovers from no match @regression', async ({ page }) => {
    await openLabels(page)
    await searchField(page).fill('secu')
    await expect(labelItems(page)).toHaveText([/Security/])
    await expect(openLabel(page, 'Security')).toBeVisible()

    await searchField(page).fill('infra')
    await expect(page.getByRole('heading', { name: 'No labels match “infra”' })).toBeVisible()
    await page.getByRole('button', { name: 'Clear search' }).last().click()
    await expect(labelItems(page)).toHaveCount(3)
  })

  test('sorts by name, most used or newest and keeps the open label @regression', async ({ page }) => {
    const { longName } = await openLabels(page)
    await expect(labelRow(page, 'Compliance')).toHaveAttribute('aria-current', 'true')

    await page.getByRole('button', { name: 'Sort: Name A–Z' }).click()
    await page.getByRole('menuitemradio', { name: 'Most used' }).click()
    await expect(labelItems(page)).toHaveText([/Security/, new RegExp(longName), /Compliance/])
    await expect(labelRow(page, 'Compliance')).toHaveAttribute('aria-current', 'true')

    // A label that only exists on a policy has no date of its own, so it comes last.
    await page.getByRole('button', { name: 'Sort: Most used' }).click()
    await page.getByRole('menuitemradio', { name: 'Newest' }).click()
    await expect(labelItems(page)).toHaveText([/Security/, /Compliance/, new RegExp(longName)])
  })

  test('the Unused tab lists the labels no policy uses @regression', async ({ page }) => {
    await openLabels(page, { labels: ['Compliance', 'Security'] })
    await page.getByRole('button', { name: 'Unused 1', exact: true }).click()
    await expect(labelItems(page)).toHaveText([/Compliance/])
    await expect(openLabel(page, 'Compliance')).toBeVisible()
    await page.getByRole('button', { name: 'All labels' }).click()
    await expect(labelItems(page)).toHaveCount(3)
  })

  test('the Unused tab says when every label is in use @regression', async ({ page }) => {
    await openLabels(page, { labels: ['Security'] })
    await page.getByRole('button', { name: 'Unused', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Every label is in use' })).toBeVisible()
    await page.getByRole('button', { name: 'Show all labels' }).click()
    await expect(labelItems(page)).toHaveCount(2)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`passes an accessibility check in the ${theme} theme @a11y`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme })
      await openLabels(page)
      await labelRow(page, 'Security').click()
      await expect(openLabel(page, 'Security').getByRole('link', { name: 'Code review' })).toBeVisible()
      const results = await new AxeBuilder({ page }).include('.labels-page').analyze()
      expect(results.violations).toEqual([])
    })
  }

  test('fits a phone with a long name and full-size rows @mobile @a11y', async ({ page }) => {
    const { longName } = await openLabels(page)
    await expect(labelRow(page, longName)).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    const box = await labelRow(page, longName).boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(44)
    // The label chosen on a phone comes into view below the list.
    await labelRow(page, 'Security').click()
    await expect(openLabel(page, 'Security').getByRole('heading', { level: 2 })).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
