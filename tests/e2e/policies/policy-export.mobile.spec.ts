import { readFile } from 'node:fs/promises'
import { horizontalOverflow, openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('export policies on phones', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated export states')
  test.use({ viewport: { width: 390, height: 844 } })

  test('opens a bottom sheet, downloads the file, and fits without overflow @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Mobile export rule', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: /^Export \d+ polic/ })
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText('One Markdown file: text, status, dates, author and approvals.')
    await expect(sheet.getByRole('button', { name: 'Export Markdown' })).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    const [download] = await Promise.all([page.waitForEvent('download'), sheet.getByRole('button', { name: 'Export Markdown' }).click()])
    const content = await readFile(await download.path(), 'utf8')
    expect(content).toContain('Mobile export rule')
    expect(content).toMatch(/End of file: \d+ (?:policy|policies)\.\n$/)
    await expect(page.getByText(/Export ready\. \d+ (?:policy|policies) in one file\./)).toBeVisible()
  })

  test('switches from too-many-policies sheet to the filter sheet @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Mobile limit rule', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', '413-policies'))

    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await page.getByRole('button', { name: 'Export Markdown' }).click()
    const sheet = page.getByRole('dialog', { name: 'Too many policies for one file' })
    await expect(sheet).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await sheet.getByRole('button', { name: 'Change filters' }).click()
    await expect(page.getByRole('dialog', { name: 'Filter', exact: true })).toBeVisible()
  })

  test('hides Export for reviewers on phones @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Mobile reviewer rule', 'publish')
    const page = await team.as('reviewer')
    await openPolicies(page, team)
    await expect(page.getByRole('link', { name: 'Mobile reviewer rule' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0)
  })
})
