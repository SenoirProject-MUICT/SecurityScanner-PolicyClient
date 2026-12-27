import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const exportButton = (page: Page) => page.getByRole('button', { name: 'Export', exact: true })
const exportDialog = (page: Page, name: string | RegExp = /^Export|^Too /) => page.getByRole('dialog', { name })
const confirmButton = (page: Page) => page.getByRole('button', { name: 'Export Markdown' })
const lastSent = (page: Page) =>
  page.evaluate(() => {
    const raw = sessionStorage.getItem('mock-last:policy-export')
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null
  })

test.describe('export policies to a file', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated export failures')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('exports every policy without policyIds and checks the file trailer @smoke @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('admin', 'Access reviews every quarter', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Review production access.', severity: 'high', labels: ['Audit', 'Operations'], status: 'active' })
    await openPolicies(page, team)

    await exportButton(page).click()
    const dialog = exportDialog(page, /^Export \d+ polic/)
    await expect(dialog).toContainText('One Markdown file: text, status, dates, author and approvals.')
    await expect(dialog).toContainText('It includes people’s names. The audit log records the export.')

    const [download] = await Promise.all([page.waitForEvent('download'), confirmButton(page).click()])
    expect(download.suggestedFilename()).toMatch(/^zentra-policies-.*\.md$/)
    const content = await readFile(await download.path(), 'utf8')
    expect(content).toContain('# Policies of ')
    expect(content).toContain('Access reviews every quarter')
    expect(content).toMatch(/\n---\n\nEnd of file: \d+ (?:policy|policies)\.\n$/)

    const sent = await lastSent(page)
    expect(sent).not.toBeNull()
    expect('policyIds' in sent!).toBe(false)
    expect(sent!.localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    await expect(page.getByText(/Export ready\. \d+ (?:policy|policies) in one file\./)).toBeVisible()
    await expect(dialog).toBeHidden()
    await expect(exportButton(page)).toBeFocused()
  })

  test('sends policyIds for the current filters and names them in the box @regression', async ({ team }) => {
    await team.setReview(false)
    const first = await team.createPolicy('admin', 'On operations rule', 'publish')
    await team.createPolicy('admin', 'Draft security rule', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, first, { status: 'active', labels: ['Operations'] })
    await openPolicies(page, team)

    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('radio', { name: /^On\b/ }).click()
    await sheet.getByRole('checkbox', { name: /^Operations\b/ }).click()
    await sheet.getByRole('button', { name: /Show 1 polic/ }).click()

    await exportButton(page).click()
    const dialog = exportDialog(page, 'Export 1 policy')
    await expect(dialog).toContainText('One Markdown file with every policy that matches: On, Operations.')

    const [download] = await Promise.all([page.waitForEvent('download'), confirmButton(page).click()])
    const content = await readFile(await download.path(), 'utf8')
    expect(content).toContain('On operations rule')
    expect(content).not.toContain('Draft security rule')
    expect(content).toMatch(/End of file: 1 policy\.\n$/)

    const sent = await lastSent(page)
    expect(sent!.policyIds).toEqual([first])
    await expect(page.getByText('Export ready. 1 policy in one file.')).toBeVisible()
  })

  test('hides Export for reviewers @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Reviewer visible rule', 'publish')
    const page = await team.as('reviewer')
    await openPolicies(page, team)
    await expect(page.getByRole('link', { name: 'Reviewer visible rule' })).toBeVisible()
    await expect(exportButton(page)).toHaveCount(0)
  })

  test('hides Export when there are no policies, and greys it with a tooltip when filters match nothing @regression', async ({ team }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.evaluate(() => localStorage.setItem('policy-desk.policies.v2', '[]'))
    await openPolicies(page, team)
    await expect(page.getByRole('heading', { name: 'Write your first policy' })).toBeVisible()
    await expect(exportButton(page)).toHaveCount(0)

    await team.createPolicy('admin', 'Only one policy', 'publish')
    await openPolicies(page, team)
    await page.getByPlaceholder('Search titles, text, labels, people').fill('zzzzzz-no-match')
    await expect(page.getByText('No policies match')).toBeVisible()
    await expect(exportButton(page)).toBeDisabled()
    await exportButton(page).locator('..').hover()
    await expect(page.getByRole('tooltip')).toHaveText('No policies to export')
  })

  test('reports when some policies were deleted meanwhile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Kept policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-export-missing', '1'))

    await exportButton(page).click()
    await Promise.all([page.waitForEvent('download'), confirmButton(page).click()])
    await expect(page.getByText(/Export ready\. \d+ (?:policy|policies) in one file\. 1 was deleted\./)).toBeVisible()
  })

  test('shows Preparing while exporting @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Slow export policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-export', '1500'))

    await exportButton(page).click()
    await confirmButton(page).click()
    await expect(exportDialog(page).getByRole('button', { name: 'Preparing…' })).toBeDisabled()
  })

  test('never saves a cut-off file and allows retrying @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Cut-off test policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-export-cut-short', '1'))

    let downloaded = false
    page.on('download', () => { downloaded = true })

    await exportButton(page).click()
    await confirmButton(page).click()
    await expect(exportDialog(page).getByRole('alert')).toHaveText('The export was cut short. Nothing was saved. Try again.')
    expect(downloaded).toBe(false)

    await page.evaluate(() => sessionStorage.removeItem('mock-export-cut-short'))
    const [download] = await Promise.all([page.waitForEvent('download'), exportDialog(page).getByRole('button', { name: 'Try again' }).click()])
    expect(download.suggestedFilename()).toMatch(/\.md$/)
  })

  test('distinguishes too many policies from too much history on 413 @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Limit test policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', '413-policies'))
    await exportButton(page).click()
    await confirmButton(page).click()
    const policiesDialog = exportDialog(page, 'Too many policies for one file')
    await expect(policiesDialog).toContainText('612 policies match. One file holds up to 500.')
    await expect(policiesDialog).toContainText('Add a filter, or select the policies you need.')
    await policiesDialog.getByRole('button', { name: 'Change filters' }).click()
    await expect(page.getByRole('dialog', { name: 'Filter', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Filter', exact: true })).toBeHidden()

    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', '413-history'))
    await exportButton(page).click()
    await confirmButton(page).click()
    const historyDialog = exportDialog(page, 'Too much history for one file')
    await expect(historyDialog).toContainText('more than 10,000 history entries')
    await expect(historyDialog).toContainText('Add a filter, or select fewer policies.')
  })

  test('shows Retry-After wait on 429, role-changed text on 403, and retry on offline or server error @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Error test policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    // 429
    await page.evaluate(() => sessionStorage.setItem('mock-export-rate-limit', '310'))
    await exportButton(page).click()
    await confirmButton(page).click()
    await expect(exportDialog(page).getByRole('alert')).toHaveText('You can export again in 6 minutes.')
    await expect(confirmButton(page)).toBeDisabled()
    await page.evaluate(() => sessionStorage.removeItem('mock-export-rate-limit'))
    await page.keyboard.press('Escape')
    await expect(exportDialog(page)).toBeHidden()

    // 403
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', '403'))
    await exportButton(page).click()
    await confirmButton(page).click()
    await expect(exportDialog(page).getByRole('alert')).toHaveText('You can’t export policies any more. Ask the workspace owner.')
    await page.keyboard.press('Escape')
    await expect(exportDialog(page)).toBeHidden()

    // Offline
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', 'offline'))
    await exportButton(page).click()
    await confirmButton(page).click()
    await expect(exportDialog(page).getByRole('alert')).toHaveText('Could not reach Zentra. Check your connection and try again.')
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-export', '500'))
    await exportDialog(page).getByRole('button', { name: 'Try again' }).click()
    await expect(exportDialog(page).getByRole('alert')).toHaveText('The file couldn’t be prepared. Nothing was exported.')
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-export'))
    const [download] = await Promise.all([page.waitForEvent('download'), exportDialog(page).getByRole('button', { name: 'Try again' }).click()])
    expect(download.suggestedFilename()).toMatch(/\.md$/)
  })
})
