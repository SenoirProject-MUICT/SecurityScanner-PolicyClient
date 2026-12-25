import { expect, test } from '../support/fixtures'
import { labelHeading, labelItems, labelRow, moreActions, openLabel, openLabels, searchField } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('The open label', () => {
  test('shows who made it and the policies that use it @smoke', async ({ page }) => {
    const { workspaceId, longName } = await openLabels(page)
    await labelRow(page, 'Security').click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/labels\\?label=label-1$`))

    const open = openLabel(page, 'Security')
    await expect(open).toContainText('2 policies')
    await expect(open).toContainText('Created by Alex Admin')
    await expect(open).toContainText(/(5 Sep|Sep 5),? 2026/)
    const policies = open.getByRole('list', { name: 'Policies' }).getByRole('listitem')
    await expect(policies).toHaveCount(2)
    const review = policies.filter({ has: page.getByRole('link', { name: 'Code review' }) })
    await expect(review).toContainText('Draft')
    await expect(review).toContainText('severity')
    // The other labels of a policy show on it; the open one does not repeat.
    await expect(review).toContainText(longName)
    await expect(review).not.toContainText('Security')

    await review.getByRole('link', { name: 'Code review' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies/p2$`))
  })

  test('shows the stored colour and description, and search finds the description @regression', async ({ page }) => {
    const description = 'Who may sign in, and what they can reach.'
    await openLabels(page, { stored: { Security: { color: 'rose', description } } })
    await searchField(page).fill('sign in')
    await expect(labelItems(page)).toHaveText([/Security/])
    await expect(openLabel(page, 'Security')).toContainText(description)
    await expect(labelHeading(page, 'Security').locator('[data-color]')).toHaveAttribute('data-color', 'rose')
    await expect(labelRow(page, 'Security').locator('[data-color]')).toHaveAttribute('data-color', 'rose')
  })

  test('opens the label named in the link @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await expect(openLabel(page, 'Security')).toBeVisible()
    await expect(labelRow(page, 'Security')).toHaveAttribute('aria-current', 'true')
  })

  test('opens the first label when the link names none that exists @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=gone' })
    await expect(openLabel(page, 'Compliance')).toBeVisible()
    await expect(labelRow(page, 'Compliance')).toHaveAttribute('aria-current', 'true')
  })

  test('shows eight policies, then the rest on request @regression', async ({ page }) => {
    const policies = Array.from({ length: 12 }, (_, index) => ({ name: `Rule ${index + 1}`, labels: ['Security'] }))
    await openLabels(page, { policies, query: '?label=label-1' })
    const rows = openLabel(page, 'Security').getByRole('list', { name: 'Policies' }).getByRole('listitem')
    await expect(rows).toHaveCount(8)
    await page.getByRole('button', { name: 'Show 4 more' }).click()
    await expect(rows).toHaveCount(12)
  })

  test('says an unused label has no policies @regression', async ({ page }) => {
    await openLabels(page)
    const open = openLabel(page, 'Compliance')
    await expect(open.getByRole('heading', { name: 'No policies use this label' })).toBeVisible()
    await expect(open.getByRole('button', { name: 'Delete label' })).toBeVisible()
  })

  test('says a label without a record was added on a policy @regression', async ({ page }) => {
    const { longName, workspaceId } = await openLabels(page)
    await labelRow(page, longName).click()
    await expect(openLabel(page, longName)).toContainText('Added on a policy')
    await page.reload()
    await expect(openLabel(page, longName)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/labels\\?label=`))
  })

  test('leads to the label’s policies on the Policies page @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await moreActions(page, 'Security').click()
    await page.getByRole('menuitem', { name: 'Show in Policies' }).click()
    await expect(page).toHaveURL(/\/policies\?label=Security$/)
  })
})
