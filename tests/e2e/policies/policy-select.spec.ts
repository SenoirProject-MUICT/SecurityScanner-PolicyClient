import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { setMockPolicy } from '../support/policy-detail'

const selectButton = (page: Page) => page.getByRole('button', { name: 'Select', exact: true })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })
const rowCheckbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })
const lastBulk = (page: Page) =>
  page.evaluate(() => {
    const raw = sessionStorage.getItem('mock-last:policy-bulk')
    return raw ? (JSON.parse(raw) as { workspaceId: string; action: string; items: { id: string; updatedAt: string }[]; localDate?: string }) : null
  })
const lastExport = (page: Page) =>
  page.evaluate(() => {
    const raw = sessionStorage.getItem('mock-last:policy-export')
    return raw ? (JSON.parse(raw) as { workspaceId: string; policyIds?: string[]; localDate?: string }) : null
  })

test.describe('select several policies', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated bulk states')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('starts select mode, greys actions with 0 selected, turns on picked policies, and sends bulk payload @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const first = await team.createPolicy('admin', 'Alpha policy', 'publish')
    const second = await team.createPolicy('admin', 'Beta policy', 'publish')
    const third = await team.createPolicy('admin', 'Gamma policy', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, first, { status: 'inactive' })
    await setMockPolicy(page, second, { status: 'inactive' })
    await setMockPolicy(page, third, { status: 'inactive' })
    await openPolicies(page, team)

    await selectButton(page).click()
    await expect(bar(page)).toBeVisible()
    await expect(bar(page)).toContainText('0 selected')
    await expect(bar(page).getByRole('button', { name: 'Turn on' })).toBeDisabled()
    await expect(bar(page).getByRole('button', { name: 'Turn off' })).toBeDisabled()
    await expect(bar(page).getByRole('button', { name: 'Export' })).toBeDisabled()
    await expect(bar(page).getByRole('button', { name: 'Delete' })).toBeDisabled()

    await rowCheckbox(page, 'Alpha policy').click()
    await rowCheckbox(page, 'Beta policy').click()
    await expect(bar(page)).toContainText('2 selected')

    await bar(page).getByRole('button', { name: 'Turn on' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Turn on 2 policies?' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Turn on 2 policies' }).click()

    await expect(page.getByText('2 policies turned on')).toBeVisible()
    await expect(bar(page)).toBeHidden()
    const sent = await lastBulk(page)
    expect(sent?.action).toBe('activate')
    expect(sent?.items.map((item) => item.id).sort()).toEqual([first, second].sort())
    expect(sent?.items.every((item) => Boolean(item.updatedAt))).toBe(true)
    expect(sent?.localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    await expect(page.getByRole('switch', { name: 'On or off: Alpha policy' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('switch', { name: 'On or off: Beta policy' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('switch', { name: 'On or off: Gamma policy' })).toHaveAttribute('aria-checked', 'false')
  })

  test('turn off dialog lists ineligible Draft and Waiting policies and skips them @regression', async ({ team }) => {
    await team.setReview(true)
    const onOne = await team.createPolicy('admin', 'Active rule one', 'publish')
    const onTwo = await team.createPolicy('admin', 'Active rule two', 'publish')
    const draftOne = await team.createPolicy('admin', 'Draft rule', 'draft')
    const waitingOne = await team.createPolicy('admin', 'Waiting rule', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, onOne, { status: 'active' })
    await setMockPolicy(page, onTwo, { status: 'active' })
    await setMockPolicy(page, draftOne, { status: 'draft' })
    await setMockPolicy(page, waitingOne, { status: 'pending' })
    await openPolicies(page, team)

    await selectButton(page).click()
    await bar(page).getByRole('button', { name: /Select all 4/ }).click()
    await expect(bar(page)).toContainText('4 selected')

    await bar(page).getByRole('button', { name: 'Turn off' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Turn off 2 policies?' })
    await expect(dialog).toContainText('They stop applying now. You can turn them on again at any time.')
    await expect(dialog).toContainText('2 of your 4 can’t be turned off:')
    await expect(dialog).toContainText('Draft rule')
    await expect(dialog).toContainText('Draft')
    await expect(dialog).toContainText('Waiting rule')
    await expect(dialog).toContainText('Waiting')
    await dialog.getByRole('button', { name: 'Turn off 2 policies' }).click()

    await expect(page.getByText('2 policies turned off')).toBeVisible()
    const sent = await lastBulk(page)
    expect(sent?.action).toBe('deactivate')
    expect(sent?.items.map((item) => item.id).sort()).toEqual([onOne, onTwo].sort())
  })

  test('shows None can be turned on when only unapproved policies are selected @regression', async ({ team }) => {
    await team.setReview(true)
    const draft = await team.createPolicy('admin', 'Only draft', 'draft')
    const waiting = await team.createPolicy('admin', 'Only waiting', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, draft, { status: 'draft' })
    await setMockPolicy(page, waiting, { status: 'pending' })
    await openPolicies(page, team)

    await selectButton(page).click()
    await bar(page).getByRole('button', { name: /Select all 2/ }).click()
    await bar(page).getByRole('button', { name: 'Turn on' }).click()

    const dialog = page.getByRole('alertdialog', { name: 'None can be turned on' })
    await expect(dialog).toContainText('None of these can be turned on. They need approval first.')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()
    await expect(bar(page)).toContainText('2 selected')
  })

  test('reuses Export for picked policies only @regression', async ({ team }) => {
    await team.setReview(false)
    const first = await team.createPolicy('admin', 'Export picked one', 'publish')
    await team.createPolicy('admin', 'Export skipped two', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await selectButton(page).click()
    await rowCheckbox(page, 'Export picked one').click()
    await bar(page).getByRole('button', { name: 'Export' }).click()

    const popover = page.getByRole('dialog', { name: 'Export 1 policy' })
    await expect(popover).toBeVisible()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      popover.getByRole('button', { name: 'Export Markdown' }).click(),
    ])
    const content = await readFile(await download.path(), 'utf8')
    expect(content).toContain('Export picked one')
    expect(content).not.toContain('Export skipped two')
    expect((await lastExport(page))?.policyIds).toEqual([first])
  })

  test('select all covers only filtered policies and warns when over 200 are selected @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Seed rule', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    // Seed 205 policies in local storage so Select all exceeds the 200 limit without cutting off.
    await page.evaluate(
      ([policiesKey, wsId]) => {
        const now = new Date().toISOString()
        const existing = JSON.parse(localStorage.getItem(policiesKey) ?? '[]') as { ownerId: string; createdBy: string }[]
        const template = existing[0]
        const rows = Array.from({ length: 205 }, (_, i) => ({
          id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
          workspaceId: wsId,
          name: `Bulk policy ${String(i + 1).padStart(3, '0')}`,
          description: 'Generated for bulk limit check.',
          labels: i < 2 ? ['Audit'] : ['Operations'],
          severity: 'medium',
          status: 'active',
          effectiveFrom: null,
          effectiveUntil: null,
          ownerId: template?.ownerId ?? 'mock-e2e-admin',
          createdBy: template?.createdBy ?? 'Alex Admin',
          createdAt: now,
          updatedAt: now,
          version: 1,
          submittedBy: null,
          submittedAt: null,
        }))
        localStorage.setItem(policiesKey, JSON.stringify(rows))
      },
      [mockKeys.policies, team.workspaceId] as const,
    )
    await openPolicies(page, team)

    // Filter down to 2 policies -> Select all picks only those 2.
    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('checkbox', { name: /^Audit\b/ }).click()
    await sheet.getByRole('button', { name: /Show 2 polic/ }).click()
    await selectButton(page).click()
    await bar(page).getByRole('button', { name: /Select all 2/ }).click()
    await expect(bar(page)).toContainText('2 selected')
    await bar(page).getByRole('button', { name: 'Cancel' }).click()

    // Clear filter -> Select all 205 -> must never cut off silently, disables bulk mutations.
    await page.getByRole('button', { name: 'Clear all' }).click()
    await selectButton(page).click()
    await bar(page).getByRole('button', { name: /Select all 205/ }).click()
    await expect(bar(page)).toContainText('205 selected')
    await expect(page.getByText('You can change up to 200 policies at a time.')).toBeVisible()
    await expect(bar(page).getByRole('button', { name: 'Turn on' })).toBeDisabled()
    await expect(bar(page).getByRole('button', { name: 'Turn off' })).toBeDisabled()
    await expect(bar(page).getByRole('button', { name: 'Delete' })).toBeDisabled()
  })

  test('hides Select for reviewers and shows no labels action @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Visible to reviewer', 'publish')
    const reviewerPage = await team.as('reviewer')
    await openPolicies(reviewerPage, team)
    await expect(reviewerPage.getByRole('link', { name: 'Visible to reviewer' })).toBeVisible()
    await expect(selectButton(reviewerPage)).toHaveCount(0)

    const adminPage = await team.as('admin')
    await openPolicies(adminPage, team)
    await selectButton(adminPage).click()
    await expect(bar(adminPage).getByRole('button', { name: /label/i })).toHaveCount(0)
  })

  test('unselects hidden policies and notifies when the URL filter changes while selecting @regression', async ({ team }) => {
    await team.setReview(false)
    const audit = await team.createPolicy('admin', 'Audit only policy', 'publish')
    const ops = await team.createPolicy('admin', 'Operations only policy', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, audit, { labels: ['Audit'] })
    await setMockPolicy(page, ops, { labels: ['Operations'] })
    await openPolicies(page, team)

    // Open the filtered URL first, then push the unfiltered URL via history so Back changes the URL while selecting.
    await page.goto(`/${team.workspaceId}/policies?label=Audit`)
    await expect(page.getByRole('link', { name: 'Audit only policy' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Operations only policy' })).toHaveCount(0)

    await page.evaluate((path) => {
      window.history.pushState({}, '', path)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, `/${team.workspaceId}/policies`)
    await expect(page.getByRole('link', { name: 'Operations only policy' })).toBeVisible()

    await selectButton(page).click()
    await rowCheckbox(page, 'Audit only policy').click()
    await rowCheckbox(page, 'Operations only policy').click()
    await expect(bar(page)).toContainText('2 selected')

    // Go back in history -> only Audit is shown now; wait for pruning notice.
    await page.goBack()
    await expect(bar(page)).toContainText('1 selected')
    await expect(page.locator('[data-slot="state-notice"]').getByText('1 selected policy is no longer shown and was unselected.')).toBeVisible()
  })
})
