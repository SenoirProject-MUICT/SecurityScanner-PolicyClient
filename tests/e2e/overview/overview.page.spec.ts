import { expect, test } from '../support/fixtures'
import { controlledChartStorage, openOverview, seedOverview, WORKSPACE_ID } from '../support/overview'
import { buildMockSeed, MOCK_KEYS } from '../support/seed-mock'

test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

test.describe('Overview page', () => {
  test('shows the four numbers from the workspace data @smoke @regression', async ({ page }) => {
    await openOverview(page)

    const applying = page.locator('.ov-stat[data-stat="applying"]')
    await expect(applying.locator('.ov-stat-label')).toHaveText('Applying now')
    await expect(applying.locator('.ov-stat-value')).toHaveText('4')
    await expect(applying.locator('.ov-stat-note')).toHaveText('of 10 policies')
    await expect(applying).toHaveAttribute('href', `/${WORKSPACE_ID}/policies?status=active`)

    const waiting = page.locator('.ov-stat[data-stat="waiting"]')
    await expect(waiting.locator('.ov-stat-label')).toHaveText('Waiting for approval')
    await expect(waiting.locator('.ov-stat-value')).toHaveText('2')
    await expect(waiting.locator('.ov-stat-note')).toContainText(/oldest (\d+ days?|today)/)
    await expect(waiting).toHaveAttribute('href', `/${WORKSPACE_ID}/policies?status=pending`)

    const changes = page.locator('.ov-stat[data-stat="changes"]')
    await expect(changes.locator('.ov-stat-label')).toHaveText('Changes, last 7 days')
    await expect(changes.locator('.ov-stat-value')).toHaveText('8')
    await expect(changes.locator('.ov-stat-note')).toContainText('+4 vs the 7 days before')

    const pullRequests = page.locator('.ov-stat[data-stat="prs"]')
    await expect(pullRequests.locator('.ov-stat-label')).toHaveText('Open pull requests')
    await expect(pullRequests.locator('.ov-stat-value')).toHaveText('3')
    await expect(pullRequests.locator('.ov-stat-note')).toHaveText('2 failing checks')
    await expect(pullRequests).toHaveAttribute('href', `/${WORKSPACE_ID}/repositories`)
  })

  test('needs attention lists only the rows with a count and links each to its list @smoke @regression', async ({ page }) => {
    await openOverview(page)

    const attention = page.locator('.ov-attention')
    await expect(attention.getByRole('heading', { name: 'Needs attention' })).toBeVisible()
    const rows = attention.locator('.ov-attention-row')
    await expect(rows).toHaveCount(6)

    const expected = [
      ['Waiting for your approval', '2', 'link', `/${WORKSPACE_ID}/policies?status=pending`],
      ['Your policies with changes requested', '1', 'link', `/${WORKSPACE_ID}/policies?status=rejected`],
      ['Your drafts not submitted', '2', 'link', `/${WORKSPACE_ID}/policies?status=draft`],
      ['Starting or ending in the next 7 days', '2', 'link', '#coming-up'],
      ['Pull requests with failing checks', '2', 'link', `/${WORKSPACE_ID}/repositories`],
      ['Invitations not accepted', '1', 'link', `/${WORKSPACE_ID}/team`],
    ] as const
    for (const [index, [label, count, , href]] of expected.entries()) {
      const row = rows.nth(index)
      await expect(row).toContainText(label)
      await expect(row.locator('.ov-count')).toHaveText(count)
      await expect(row).toHaveAttribute('href', href)
    }
    // Failing checks carry the danger count style; zero rows are hidden.
    await expect(rows.nth(4).locator('.ov-count')).toHaveClass(/is-hot/)
    await expect(attention).not.toContainText('Repositories that failed to sync')

    await rows.first().click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/policies\\?status=pending$`))
    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
  })

  test('needs attention shows an all-clear when nothing is waiting', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const storage = controlledChartStorage()
    const workspaces = JSON.parse(seed.storage[MOCK_KEYS.workspaces]) as { workspaces: Array<Record<string, unknown>>; members: Array<Record<string, unknown>> }
    workspaces.members = workspaces.members.filter((member) => member.status !== 'invited')
    await openOverview(page, {
      storage: {
        ...storage,
        [MOCK_KEYS.workspaces]: JSON.stringify(workspaces),
        [MOCK_KEYS.repositories]: '{}',
      },
    })

    const attention = page.locator('.ov-attention')
    await expect(attention).toContainText('Nothing needs you right now.')
    await expect(attention.locator('.ov-attention-row')).toHaveCount(0)
  })

  test('the period control changes the chart and the Changes number, and survives a reload @smoke', async ({ page }) => {
    await openOverview(page)
    const period = page.getByRole('radiogroup', { name: 'Period' })
    await expect(period.getByRole('radio', { name: '7 days' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('.ov-stat[data-stat="changes"] .ov-stat-label')).toHaveText('Changes, last 7 days')
    await expect(page.locator('.ov-changes .ov-chart-day')).toHaveCount(7)

    await period.getByRole('radio', { name: '30 days' }).click()
    await expect(page).toHaveURL(/[?&]period=30/)
    await expect(page.locator('.ov-stat[data-stat="changes"] .ov-stat-label')).toHaveText('Changes, last 30 days')
    await expect(page.locator('.ov-stat[data-stat="changes"] .ov-stat-value')).toHaveText('12')
    await expect(page.locator('.ov-stat[data-stat="changes"] .ov-stat-note')).toContainText('+12 vs the 30 days before')
    await expect(page.locator('.ov-changes .ov-chart-day')).toHaveCount(30)

    await page.reload()
    await expect(period.getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('.ov-changes .ov-chart-day')).toHaveCount(30)

    await period.getByRole('radio', { name: '90 days' }).click()
    await expect(page.locator('.ov-changes .ov-chart-day')).toHaveCount(90)
    await expect(page.locator('.ov-stat[data-stat="changes"] .ov-stat-label')).toHaveText('Changes, last 90 days')
  })

  test('where your policies stand lists every status with a link to the filtered library @smoke', async ({ page }) => {
    await openOverview(page)
    const status = page.locator('.ov-status')

    const expected = [['active', 'Active', '4'], ['pending', 'Pending approval', '2'], ['draft', 'Draft', '2'], ['rejected', 'Rejected', '1'], ['inactive', 'Inactive', '1'], ['scheduled', 'Scheduled', '0']] as const
    await expect(status.locator('.ov-status-row')).toHaveCount(6)
    for (const [value, label, count] of expected) {
      const row = status.locator(`.ov-status-row[data-status="${value}"]`)
      await expect(row).toHaveAttribute('href', `/${WORKSPACE_ID}/policies?status=${value}`)
      await expect(row.locator('.ov-status-name')).toContainText(label)
      await expect(row.locator('.ov-status-name')).toContainText(`${count} of 10`)
      await expect(row.locator('.ov-status-count')).toHaveText(count)
    }
    await status.locator('.ov-status-row[data-status="active"]').click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/policies\\?status=active$`))
    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
  })

  test('coming up lists the next 30 days of start and end dates @regression', async ({ page }) => {
    await openOverview(page)
    const coming = page.locator('.ov-coming')
    await expect(coming.getByRole('heading', { name: 'Coming up' })).toBeVisible()
    await expect(coming).toContainText('Start and end dates in the next 30 days')
    const rows = coming.locator('.ov-coming-row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Incident response basics')
    await expect(rows.nth(0)).toContainText('Starts · still a draft')
    await expect(rows.nth(1)).toContainText('Accessible product design')
    await expect(rows.nth(1)).toContainText('Ends')
    await expect(rows.nth(2)).toContainText('Incident response basics')
    await expect(rows.nth(2)).toContainText('Ends')
    await expect(coming.getByRole('link', { name: 'Open the calendar' })).toHaveAttribute('href', `/${WORKSPACE_ID}/policies?view=calendar`)
  })

  test('Open the calendar lands on the Policies calendar view @smoke @regression', async ({ page }) => {
    await openOverview(page)
    const link = page.locator('.ov-coming').getByRole('link', { name: 'Open the calendar' })
    await expect(link).toHaveAttribute('href', `/${WORKSPACE_ID}/policies?view=calendar`)

    await link.click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/policies\\?view=calendar$`))
    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
    const calendarOption = page.getByRole('radiogroup', { name: 'Policy view' }).getByRole('radio', { name: 'Calendar', exact: true })
    // The Calendar view is added by PR #71; this assertion starts running once that PR is in main.
    if (await calendarOption.count() === 0) test.skip(true, 'The Calendar view from PR #71 is not in main yet.')
    await expect(calendarOption).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('region', { name: /^Policy calendar for / })).toBeVisible()
  })

  test('code review lists open pull requests with failing checks first and links into them @smoke', async ({ page }) => {
    await openOverview(page)
    const review = page.locator('.ov-review')
    const rows = review.locator('.ov-review-row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Expire stale sessions on the client')
    await expect(rows.nth(0)).toContainText('policydesk-web #128')
    await expect(rows.nth(0)).toContainText('Failing')
    await expect(rows.nth(1)).toContainText('Redesign the policy library empty state')
    await expect(rows.nth(1)).toContainText('Failing')
    await expect(rows.nth(2)).toContainText('Add per-customer rate limiting')
    await expect(rows.nth(2)).toContainText('payments-api #214')
    await expect(rows.nth(2)).toContainText('Running')
    await expect(review.getByRole('link', { name: 'All pull requests' })).toHaveAttribute('href', `/${WORKSPACE_ID}/repositories`)

    await rows.first().click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/repositories/[^/]+/[^/]+$`))
  })

  test('without GitHub the pull request number is hidden and code review invites a connection @regression', async ({ page }) => {
    await openOverview(page, { storage: { [MOCK_KEYS.repositories]: '{}' } })
    await expect(page.locator('.ov-stat[data-stat="prs"]')).toHaveCount(0)
    await expect(page.locator('.ov-stat')).toHaveCount(3)
    const review = page.locator('.ov-review')
    await expect(review).toContainText('Connect GitHub to see pull requests here.')
    await expect(review.getByRole('link', { name: 'Connect GitHub' })).toHaveAttribute('href', `/${WORKSPACE_ID}/repositories`)
  })

  test('with review off the strip shows Drafts and no approval rows or statuses @regression', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const workspaces = JSON.parse(seed.storage[MOCK_KEYS.workspaces]) as { workspaces: Array<Record<string, unknown>> }
    workspaces.workspaces[0].policyReviewEnabled = false
    await openOverview(page, {
      storage: {
        ...controlledChartStorage(),
        [MOCK_KEYS.workspaces]: JSON.stringify(workspaces),
      },
    })
    await expect(page.locator('.ov-stat[data-stat="drafts"] .ov-stat-label')).toHaveText('Drafts')
    await expect(page.locator('.ov-stat[data-stat="waiting"]')).toHaveCount(0)
    await expect(page.locator('.ov-status')).not.toContainText('Pending approval')
    await expect(page.locator('.ov-status')).not.toContainText('Rejected')
    await expect(page.locator('.ov-attention')).not.toContainText('Waiting for your approval')
  })

  test('an inactive policy ending in 5 days is excluded from Coming up and Needs attention @regression', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const policies = JSON.parse(seed.storage[MOCK_KEYS.policies]) as Array<Record<string, unknown>>
    const ending = new Date()
    ending.setDate(ending.getDate() + 5)
    const endingKey = `${ending.getFullYear()}-${String(ending.getMonth() + 1).padStart(2, '0')}-${String(ending.getDate()).padStart(2, '0')}`
    policies.push({
      id: 'shared-policy-switched-off', workspaceId: WORKSPACE_ID, name: 'Switched off policy', description: '', labels: [],
      status: 'inactive', effectiveFrom: null, effectiveUntil: endingKey, ownerId: 'mock-e2e-admin', createdBy: 'Alex Morgan',
      createdAt: new Date(Date.now() - 20 * 86_400_000).toISOString(), updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      version: 1, submittedBy: null, submittedAt: null,
    })
    await openOverview(page, { storage: { [MOCK_KEYS.policies]: JSON.stringify(policies) } })

    const coming = page.locator('.ov-coming')
    await expect(coming.locator('.ov-coming-row')).toHaveCount(3)
    await expect(coming).not.toContainText('Switched off policy')

    const soon = page.locator('.ov-attention-row').filter({ hasText: 'Starting or ending in the next 7 days' })
    await expect(soon.locator('.ov-count')).toHaveText('2')
  })

  test('recently updated shows the latest five policies without label chips, linking to their detail @regression', async ({ page }) => {
    await openOverview(page)
    const recent = page.locator('.ov-recent')
    const rows = recent.locator('.ov-policy-row')
    await expect(rows).toHaveCount(5)
    await expect(rows.first()).toContainText('Secure code review')
    await expect(rows.first()).toContainText('Active')
    await expect(recent).not.toContainText('Engineering')
    await expect(recent.getByRole('link', { name: 'All policies' })).toHaveAttribute('href', `/${WORKSPACE_ID}/policies`)

    await rows.first().click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/policies/[^/]+$`))
  })

  test('an empty workspace keeps the getting-started screen @smoke', async ({ page }) => {
    await seedOverview(page, { scenario: 'empty' })
    await expect(page.getByRole('region', { name: 'Getting started' })).toBeVisible()
    await expect(page.getByRole('heading', { name: /^Set up / })).toBeVisible()
    await expect(page.locator('.overview-page')).toHaveCount(0)
  })
})
