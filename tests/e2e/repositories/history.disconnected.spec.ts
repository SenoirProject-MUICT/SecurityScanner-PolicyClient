import AxeBuilder from '@axe-core/playwright'
import { horizontalOverflow } from '../support/app'
import { connectMockAccount, HISTORY_KEY, keptScan, LONG_NAME, openHistory, REPO, scanList, seedHistory } from '../support/disconnected-history'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The history is seeded into the mock server.')

test.describe('A disconnected repository’s history', () => {
  test('lists its scans newest first with each review’s outcome @smoke', async ({ team }) => {
    const page = await openHistory(team)

    await expect(page.getByRole('heading', { level: 1, name: 'payments-api' })).toBeVisible()
    await expect(page.getByText('Disconnected Nov 4, 2026')).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'This history is read-only. Connect acme-labs again to bring the repository back.' }).getByRole('button', { name: 'Connect GitHub' })).toBeVisible()

    const rows = scanList(page).getByRole('listitem')
    await expect(rows.getByRole('heading')).toHaveText([/Let the refund agent call the ledger API\s*#143/, /Expire stale sessions on the client\s*#128/, 'Pull request #126', 'Pull request #121'])
    await expect(rows.nth(0)).toContainText('On hold · highest finding High')
    await expect(rows.nth(0)).toContainText('Riley Secadmin')
    await expect(rows.nth(1)).toContainText('Risky · Critical · Hidden instructions, Data exfiltration')
    await expect(rows.nth(1)).toContainText('Decided Nov 2, 2026')
    await expect(rows.nth(2)).toContainText('The scanner allowed it')
    await expect(rows.nth(3)).toContainText('The scanner blocked it · 1 Critical')
    await expect(rows.nth(3)).toContainText('Scanned Oct 27, 2026')

    await expect(rows.nth(0).getByRole('link')).toHaveAttribute('href', new RegExp(`/${team.workspaceId}/security-reviews/kept-review-open$`))
    await expect(rows.nth(3).getByRole('link')).toHaveAttribute('href', new RegExp(`/repositories/${REPO}/scans/kept-scan-121$`))
    await expect(page.getByRole('tab')).toHaveCount(0)
  })

  test('the owner filters by review outcome, with totals, and the choice stays in the address @regression', async ({ team }) => {
    const page = await openHistory(team)
    const filter = page.getByRole('group', { name: 'Show' })
    await expect(filter.getByRole('button', { name: /^All\s*4/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(filter.getByRole('button', { name: /^Reviewed\s*1/ })).toBeVisible()
    await filter.getByRole('button', { name: /^On hold\s*1/ }).click()

    await expect(page).toHaveURL(/show=on-hold/)
    await expect(scanList(page).getByRole('listitem')).toHaveCount(1)
    await page.reload()
    await expect(filter.getByRole('button', { name: /^On hold\s*1/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(scanList(page).getByRole('listitem')).toHaveCount(1)
  })

  test('shows 25 at a time @regression', async ({ team }) => {
    const scans = Array.from({ length: 31 }, (_, index) => keptScan(200 - index, '2026-10-01', { created_at: new Date(Date.UTC(2026, 9, 30) - index * 3_600_000).toISOString() }))
    const page = await openHistory(team, 'owner', { scans })

    await expect(scanList(page).getByRole('listitem')).toHaveCount(25)
    await expect(page.getByText('Showing 25 of 31 scans')).toBeVisible()
    await page.getByRole('button', { name: 'Show 6 more' }).click()
    await expect(scanList(page).getByRole('listitem')).toHaveCount(31)
    await expect(page.getByRole('button', { name: /^Show \d+ more$/ })).toHaveCount(0)
  })

  test('reads the disconnected list again after connecting @regression', async ({ team }) => {
    const page = await openHistory(team)
    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
    // As the server would once the repository is back: it leaves the disconnected list.
    await page.evaluate((key) => localStorage.removeItem(key), HISTORY_KEY)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()

    await expect(page.getByRole('heading', { name: 'Repository not available' })).toBeVisible()
  })

  test('a security admin sees outcomes but is told only the owner can connect again @regression', async ({ team }) => {
    const page = await openHistory(team, 'security_admin')

    await expect(page.getByRole('status').filter({ hasText: 'acme-labs is disconnected, so this history is read-only. Only the workspace owner can connect it again.' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
    await expect(page.getByRole('group', { name: 'Show' })).toBeVisible()
    await expect(scanList(page).getByRole('listitem').nth(1)).toContainText('Risky')
  })

  test('a reviewer sees scans without review outcomes or counts @regression', async ({ team }) => {
    const page = await openHistory(team, 'reviewer')

    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
    await expect(page.getByRole('group', { name: 'Show' })).toHaveCount(0)
    await expect(scanList(page)).not.toContainText(/Risky|On hold/)
    await expect(scanList(page).getByRole('listitem').nth(1)).toContainText('The scanner asked for a review')
    await expect(scanList(page).getByRole('link', { name: /Expire stale sessions/ })).toHaveAttribute('href', /\/scans\/kept-scan-128$/)
  })

  test('a repository removed from the GitHub App points the owner to GitHub @regression', async ({ team }) => {
    const page = await team.as('owner')
    await connectMockAccount(page, team)
    await seedHistory(page, team, { reason: 'repository_removed' })
    await page.goto(`/${team.workspaceId}/repositories/${REPO}`)

    await expect(page.getByText('Removed from the GitHub App Nov 4, 2026')).toBeVisible()
    const notice = page.getByRole('status').filter({ hasText: 'Give the GitHub App access to this repository again to bring it back.' })
    await expect(notice.getByRole('link', { name: 'Manage on GitHub' })).toHaveAttribute('href', 'https://github.com/organizations/acme-labs/settings/installations/48213907')
  })

  test('offers no action when the workspace uses another account @regression', async ({ team }) => {
    const page = await team.as('owner')
    await connectMockAccount(page, team)
    await seedHistory(page, team, { account: 'northwind-legacy' })
    await page.goto(`/${team.workspaceId}/repositories/${REPO}`)

    const notice = page.getByRole('status').filter({ hasText: 'This workspace now uses acme-labs, so northwind-legacy can’t be connected as well.' })
    await expect(notice).toBeVisible()
    await expect(notice.getByRole('button')).toHaveCount(0)
    await expect(notice.getByRole('link')).toHaveCount(0)
  })

  test('says when nothing was kept @regression', async ({ team }) => {
    const page = await openHistory(team, 'owner', { scans: [] })
    await expect(page.getByRole('heading', { name: 'No scans were kept' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('button', { name: 'Back to Repository' }).or(page.getByRole('main').getByRole('link', { name: 'Back to Repository' }))).toBeVisible()
  })

  test('offers to try again when the history cannot be read @regression', async ({ team }) => {
    const page = await openHistory(team)
    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
    // Set once the page knows its repository, so only the next read of scans fails.
    await page.evaluate(() => sessionStorage.setItem('e2e-history-fail', '1'))
    await page.getByRole('button', { name: /^On hold/ }).click()

    await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t load this history' })).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('e2e-history-fail'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(scanList(page).getByRole('listitem')).toHaveCount(1)
  })

  test('an old pull request link says the copy is gone and leads to the history @regression', async ({ team }) => {
    const page = await openHistory(team)
    await page.goto(`/${team.workspaceId}/repositories/${REPO}/request-removed`)

    await expect(page.getByRole('heading', { name: 'This pull request’s copy is gone' })).toBeVisible()
    const view = page.getByRole('main').getByRole('button', { name: 'View the history' }).or(page.getByRole('main').getByRole('link', { name: 'View the history' }))
    await view.click()
    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
  })

  test('passes an accessibility scan @a11y', async ({ team }) => {
    const page = await openHistory(team)
    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
    expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([])
  })

  test('fits a phone with long names and 44px targets @mobile', async ({ team }) => {
    const page = await openHistory(team, 'owner', { name: LONG_NAME, scans: [keptScan(7, '2026-10-01', { pr_title: `Move ${LONG_NAME} to the new consent ledger without a gap in the audit trail`, reasons: ['x'.repeat(120)] })] })

    await expect(scanList(page).getByRole('listitem')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const target of [page.getByRole('button', { name: /^All/ }), page.getByRole('button', { name: 'Connect GitHub' })]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })
})
