import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { horizontalOverflow, openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'

const moreButton = (page: Page) => page.getByRole('button', { name: 'More policy actions' })
const exportMenuItem = (page: Page) => page.getByRole('menuitem', { name: /^Export/ })

test.describe('export policies on phones', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated export states')
  test.use({ viewport: { width: 390, height: 844 } })

  test('opens Export from the More policy actions menu, shows a bottom sheet, and downloads the file @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Mobile export rule', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    // No standalone Export button on phone: it lives inside the "···" header menu.
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0)
    await moreButton(page).click()
    await exportMenuItem(page).click()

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
    await expect(sheet).toBeHidden()
    await expect(moreButton(page)).toBeFocused()
  })

  test('switches from too-many-policies sheet to the filter sheet @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Mobile limit rule', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', '413-policies'))

    await moreButton(page).click()
    await exportMenuItem(page).click()
    await page.getByRole('button', { name: 'Export Markdown' }).click()
    const sheet = page.getByRole('dialog', { name: 'Too many policies for one file' })
    await expect(sheet).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await sheet.getByRole('button', { name: 'Change filters' }).click()
    await expect(page.getByRole('dialog', { name: 'Filter', exact: true })).toBeVisible()
  })

  test('hides the menu when there are no policies, and greys Export with hint when filters match nothing @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.evaluate(() => localStorage.setItem('policy-desk.policies.v2', '[]'))
    await openPolicies(page, team)
    await expect(page.getByRole('heading', { name: 'Write your first policy' })).toBeVisible()
    await expect(moreButton(page)).toHaveCount(0)

    await team.createPolicy('admin', 'Only mobile policy', 'publish')
    await openPolicies(page, team)
    await page.getByPlaceholder('Search').fill('zzzzzz-no-match')
    await expect(page.getByText('No policies match')).toBeVisible()
    await moreButton(page).click()
    const item = exportMenuItem(page)
    await expect(item).toHaveAttribute('aria-disabled', 'true')
    await expect(item).toContainText('No policies to export')
  })

  test('hides More policy actions for reviewers on phones @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Mobile reviewer rule', 'publish')
    const page = await team.as('reviewer')
    await openPolicies(page, team)
    await expect(page.getByRole('link', { name: 'Mobile reviewer rule' })).toBeVisible()
    await expect(moreButton(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0)
  })
})
