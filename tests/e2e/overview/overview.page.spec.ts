import { expect, test } from '../support/fixtures'
import { openOverview, WORKSPACE_ID } from '../support/overview'
import { buildMockSeed, MOCK_KEYS } from '../support/seed-mock'

test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

test.describe('Overview page', () => {
  test('shows What needs you first with exact sections and Now marks @smoke @regression', async ({ page }) => {
    await openOverview(page)

    await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible()
    await expect(page.locator('.ov-hd')).toContainText(/things? need(s)? you\./)

    // No "AI checks" text anywhere on Overview, and the Scan trends link lives in the Scans footer.
    const overview = page.locator('.overview-page')
    await expect(overview).not.toContainText(/AI checks/i)
    await expect(overview.getByRole('link', { name: 'Scan trends', exact: true })).toHaveCount(1)
    await expect(overview.getByRole('button', { name: 'Scan again' })).toHaveCount(0)
    await expect(overview.getByRole('link', { name: 'Scan again 1 scan error' })).toBeVisible()

    // Needs you shows first 5 rows with Show more for the rest, one line per item on desktop.
    const needs = page.locator('.ov-needs')
    await expect(needs.getByRole('heading', { name: /Needs you/ })).toBeVisible()
    await expect(needs.locator('.ov-whn.is-now')).toHaveText('Now')
    const rows = needs.locator('.ov-nl > li')
    await expect(rows).toHaveCount(5)
    await expect(rows.first()).toContainText('security review')

    // On desktop 1440px, title and detail sit side by side on one row.
    await page.setViewportSize({ width: 1440, height: 900 })
    const firstRowTitle = await rows.first().locator('h3').boundingBox()
    const firstRowDetail = await rows.first().locator('p').boundingBox()
    expect(firstRowTitle && firstRowDetail).toBeTruthy()
    expect(firstRowDetail!.x).toBeGreaterThanOrEqual(firstRowTitle!.x + firstRowTitle!.width - 2)
    expect(Math.abs((firstRowTitle!.y + firstRowTitle!.height / 2) - (firstRowDetail!.y + firstRowDetail!.height / 2))).toBeLessThanOrEqual(8)

    const more = needs.getByRole('button', { name: /Show \d+ more/ })
    await expect(more).toBeVisible()
    await more.click()
    await expect(needs.locator('.ov-nl > li')).toHaveCount(await needs.locator('.ov-nl > li').count())
    expect(await needs.locator('.ov-nl > li').count()).toBeGreaterThan(5)
    await expect(needs.getByRole('button', { name: 'Show fewer' })).toBeVisible()

    // The scan error links to the pull request's Pipeline.
    const failedRow = needs.locator('.ov-nl > li[data-need="failed"]')
    await expect(failedRow).toBeVisible()
    const failedLink = failedRow.getByRole('link', { name: 'Scan again 1 scan error' })
    await expect(failedLink).toHaveAttribute('href', new RegExp(`/${WORKSPACE_ID}/repositories/[^/?]+/[^/?]+\\?tab=pipeline$`))
  })

  test('opens the failed scan in Pipeline for a security admin @regression', async ({ page }) => {
    await openOverview(page, { role: 'security_admin' })
    await page.getByRole('link', { name: 'Scan again 1 scan error' }).click()

    const pipeline = page.getByRole('tab', { name: /^Pipeline/ })
    await expect(pipeline).toHaveAttribute('aria-selected', 'true')
    const scan = page.getByRole('region', { name: 'Security scan' })
    await expect(scan.getByRole('heading', { name: /Security scan.*Scan error/i })).toBeVisible()
    await scan.getByRole('button', { name: 'Scan again' }).click()
    const dialog = page.getByRole('dialog', { name: 'Scan again?' })
    await expect(dialog).toBeVisible()
  })

  test('offers reviewers the read-only scan link @regression', async ({ page }) => {
    await openOverview(page, { role: 'reviewer' })
    await expect(page.getByRole('link', { name: 'Scan again 1 scan error' })).toBeHidden()
    await page.getByRole('link', { name: 'Open 1 scan error' }).click()

    const scan = page.getByRole('region', { name: 'Security scan' })
    await expect(scan.getByText('Only a security admin or the owner can scan again.')).toBeVisible()
    await expect(scan.getByRole('button', { name: 'Scan again' })).toBeHidden()
  })

  test('renders Scans column chart with table toggle and comparison note @smoke', async ({ page }) => {
    await openOverview(page)

    const scans = page.locator('.ov-scans')
    await expect(scans.getByRole('heading', { name: /^Scans/ })).toBeVisible()
    await expect(scans.locator('.ov-whn:not(.is-now)')).toBeVisible()
    await expect(scans.locator('.chart-column').first()).toBeVisible()
    await expect(scans).toContainText(/Against /)

    await scans.getByRole('button', { name: 'Table' }).click()
    await expect(scans.getByRole('table', { name: /Scans/ })).toBeVisible()
  })

  test('renders Important changes, Repositories, Reviews waiting, Policies, and Ending soon @smoke @regression', async ({ page }) => {
    await openOverview(page)

    const changes = page.locator('.ov-changes')
    await expect(changes.getByRole('heading', { name: 'Important changes' })).toBeVisible()
    await expect(changes.locator('.ov-ch > li').first()).toContainText('Trust checks off for kb-articles')
    await expect(changes.locator('.ov-ch > li').first().locator('small')).toContainText('Priya Shah,')
    await expect(changes.getByRole('link', { name: 'Audit log' })).toHaveAttribute('href', `/${WORKSPACE_ID}/audit-log`)

    const repos = page.locator('.ov-repos')
    await expect(repos.getByRole('heading', { name: /Repositories/ })).toBeVisible()
    await expect(repos.locator('.ov-whn.is-now')).toHaveText('Now')
    await expect(repos).toContainText('Findings in open pull requests')

    const waiting = page.locator('.ov-waiting')
    await expect(waiting.getByRole('heading', { name: /Reviews waiting/ })).toBeVisible()
    await expect(waiting.locator('.ov-whn.is-now')).toHaveText('Now')
    await expect(waiting.getByRole('link', { name: /Open reviews?/ })).toHaveAttribute('href', `/${WORKSPACE_ID}/security-reviews`)

    // Desktop right-hand column alignment: Reviews waiting starts flush under Important changes.
    await page.setViewportSize({ width: 1440, height: 900 })
    const changesBox = await changes.boundingBox()
    const waitingBox = await waiting.boundingBox()
    expect(changesBox && waitingBox).toBeTruthy()
    expect(Math.abs(waitingBox!.x - changesBox!.x)).toBeLessThanOrEqual(2)

    const policies = page.locator('.ov-policies')
    await expect(policies.getByRole('heading', { name: /Policies/ })).toBeVisible()
    await expect(policies.locator('.ov-whn.is-now')).toHaveText('Now')
    await expect(policies.locator('.chart-parts')).toContainText('Active')
    await expect(policies.locator('.chart-parts')).toContainText('Starts later')
    await expect(policies.locator('.chart-parts')).toContainText('Waiting for approval')
    await expect(policies.locator('.chart-parts')).toContainText('Draft')
    await expect(policies.locator('.chart-parts')).toContainText('Off')

    const ending = page.locator('.ov-ending')
    await expect(ending.getByRole('heading', { name: /Ending in the next 90 days/ })).toBeVisible()
    await expect(ending.locator('.ov-whn.is-now')).toHaveText('Now')
    await expect(ending.getByRole('link', { name: 'Calendar' })).toHaveAttribute('href', `/${WORKSPACE_ID}/policies?view=calendar`)
  })

  test('security admin does not see invitations and gets no hint it was omitted @regression', async ({ page }) => {
    await openOverview(page, { role: 'security_admin' })

    const needs = page.locator('.ov-needs')
    await expect(needs).toBeVisible()
    await expect(needs).not.toContainText('not joined')
    await expect(needs).not.toContainText(/invitation|invite/i)
    await expect(page.locator('.ov-waiting')).toBeVisible()
    await expect(page.locator('.ov-changes')).toContainText('Important changes')
  })

  test('reviewer sees Good to know and Changed policies, with no reviews, audit log, or hints @smoke @regression', async ({ page }) => {
    await openOverview(page, { role: 'reviewer' })

    await expect(page.locator('.ov-hd')).toContainText('You can read everything here. Nothing needs you.')
    await expect(page.getByRole('button', { name: 'Create policy' })).toHaveCount(0)

    const needs = page.locator('.ov-needs')
    await expect(needs.getByRole('heading', { name: /Good to know/ })).toBeVisible()
    await expect(needs).not.toContainText('security review')
    await expect(needs).not.toContainText('to approve')
    await expect(needs).not.toContainText('not submitted')
    await expect(needs).not.toContainText('not joined')
    await expect(needs).toContainText('an admin can fix it')

    await expect(page.locator('.ov-waiting')).toHaveCount(0)
    await expect(page.locator('.ov-changes')).toContainText('Changed policies')
    await expect(page.locator('.ov-changes')).toContainText('approved')
    await expect(page.locator('.ov-changes')).toContainText('edited')
    await expect(page.locator('.ov-changes')).toContainText('turned off')
    await expect(page.locator('.ov-changes')).toContainText('sent for approval')
    await expect(page.locator('.ov-changes')).not.toContainText('Audit log')
    await expect(page.locator('.ov-changes').getByRole('link', { name: 'All policies' })).toHaveAttribute('href', `/${WORKSPACE_ID}/policies`)
  })

  test('refreshes Needs you when returning to Overview within 30 seconds after approving a policy @regression', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const policies = (JSON.parse(seed.storage[MOCK_KEYS.policies]) as Array<Record<string, unknown>>).map((item) =>
      item.id === 'shared-policy-vendor' ? { ...item, submittedBy: 'mock-user-priya' } : item,
    )
    await openOverview(page, { storage: { [MOCK_KEYS.policies]: JSON.stringify(policies) } })

    const approveRow = page.locator('.ov-needs li[data-need="approve"]')
    await expect(approveRow).toContainText('2 policies to approve')
    await approveRow.locator('.ov-nl-action').click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/policies\\?status=pending`))

    // Open Priya's pending policy and approve it, then go straight back to Overview within 30s.
    await page.getByRole('link', { name: /Vendor security assessment/i }).first().click()
    await page.getByRole('button', { name: 'Approve' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click()
    await expect(page.getByText('Applies to AI checks').first()).toBeVisible()

    await page.getByRole('link', { name: 'Overview' }).first().click()
    await expect(page.locator('.ov-needs li[data-need="approve"]')).toContainText('1 policy to approve')
  })

  test('with policy review off, Policies hides Waiting for approval and Sent back @regression', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const workspaces = JSON.parse(seed.storage[MOCK_KEYS.workspaces]) as { workspaces: Array<Record<string, unknown>> }
    workspaces.workspaces[0].policyReviewEnabled = false
    await openOverview(page, { storage: { [MOCK_KEYS.workspaces]: JSON.stringify(workspaces) } })

    const policies = page.locator('.ov-policies')
    await expect(policies.locator('.chart-parts')).toContainText('Draft')
    await expect(policies.locator('.chart-parts')).not.toContainText('Waiting for approval')
    await expect(policies.locator('.chart-parts')).not.toContainText('Sent back')
    await expect(page.locator('.ov-needs')).not.toContainText('to approve')
  })
})
