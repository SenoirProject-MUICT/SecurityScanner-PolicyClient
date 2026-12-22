import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { openPullFromList, openPullTab } from '../support/mock-pull'
import { settingsDialog } from '../support/settings-overlay'

test.describe('Pull request detail tabs', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('switches tabs with URL sync, reload, Back/Forward, and persistent status bar @smoke @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')

    const statusBar = page.getByRole('region', { name: 'Merge status' })
    const tabList = page.getByRole('tablist')
    await expect(statusBar).toBeVisible()
    await expect(tabList).toBeVisible()

    // On a wide screen the lifecycle, with its merge actions, sits to the left of the tabs.
    expect((await statusBar.boundingBox())!.x).toBeLessThan((await tabList.boundingBox())!.x)

    // Defaults to Detail without ?tab=.
    await expect(page.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tab', { name: 'Pipeline' })).toBeVisible()
    await expect(page.getByRole('tab', { name: /^Changes\b/ })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('tab')).toBeNull()
    await expect(page.getByRole('region', { name: 'Description' })).toBeVisible()

    // Pipeline tab updates the URL and keeps status bar above tabs.
    await openPullTab(page, 'Pipeline')
    expect(new URL(page.url()).searchParams.get('tab')).toBe('pipeline')
    await expect(statusBar).toBeVisible()
    await expect(page.getByRole('region', { name: 'Pipeline' })).toBeVisible()

    // Changes tab updates the URL and keeps status bar above tabs.
    await openPullTab(page, 'Changes')
    expect(new URL(page.url()).searchParams.get('tab')).toBe('changes')
    await expect(statusBar).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Changed files' })).toBeVisible()

    // Reload preserves the active tab.
    await page.reload()
    await expect(page.getByRole('tab', { name: /^Changes\b/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('heading', { name: 'Changed files' })).toBeVisible()

    // Back button returns through Pipeline to Detail.
    await page.goBack()
    await expect(page.getByRole('tab', { name: 'Pipeline' })).toHaveAttribute('aria-selected', 'true')
    await page.goBack()
    await expect(page.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true')

    // Unknown ?tab= falls back to Detail; ?tab=checks opens Pipeline.
    const baseUrl = page.url().split('?')[0]
    await page.goto(`${baseUrl}?tab=unknown`)
    await expect(page.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true')
    await page.goto(`${baseUrl}?tab=checks`)
    await expect(page.getByRole('tab', { name: 'Pipeline' })).toHaveAttribute('aria-selected', 'true')
  })

  test('lazy-loads changed files when opening Changes and renders a collapsible file tree @regression', async ({ page, team }) => {
    await team.as('admin')
    await page.addInitScript(() => sessionStorage.setItem('mock-delay:review-request-files', '1200'))
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')

    // Files are not loaded while viewing Detail.
    await expect(page.getByRole('region', { name: 'Description' })).toBeVisible()
    await expect(page.getByRole('tree', { name: 'Changed files tree' })).toHaveCount(0)

    await openPullTab(page, 'Changes')
    await expect(page.locator('[aria-busy="true"]').filter({ hasText: 'Changed files' })).toBeVisible()

    const tree = page.getByRole('tree', { name: 'Changed files tree' })
    await expect(tree).toBeVisible({ timeout: 10_000 })

    const chargeItem = tree.locator('[data-slot="file-tree-file"]').filter({ hasText: 'charge.ts' })
    await expect(chargeItem).toContainText('+14')
    await expect(chargeItem).toContainText('−3')

    const rateLimiterItem = tree.locator('[data-slot="file-tree-file"]').filter({ hasText: 'rate-limiter.ts' })
    await expect(rateLimiterItem).toContainText('+38')
    await expect(rateLimiterItem).toContainText('−0')

    const docsItem = tree.locator('[data-slot="file-tree-file"]').filter({ hasText: 'payments.md' })
    await expect(docsItem).toContainText('+6')
    await expect(docsItem).toContainText('−0')

    // Clicking a file selects it.
    await rateLimiterItem.getByRole('button').click()
    await expect(rateLimiterItem).toHaveAttribute('aria-selected', 'true')

    // Toggling a folder collapses and expands its nested items.
    const srcFolder = tree.locator('[data-slot="file-tree-folder"]').filter({ has: page.locator('[data-slot="file-tree-name"]', { hasText: 'src' }) }).first()
    await expect(srcFolder).toHaveAttribute('aria-expanded', 'true')
    await srcFolder.locator('[data-slot="collapsible-trigger"]').first().click()
    await expect(srcFolder).toHaveAttribute('aria-expanded', 'false')
    await expect(chargeItem).toBeHidden()
    await srcFolder.locator('[data-slot="collapsible-trigger"]').first().click()
    await expect(srcFolder).toHaveAttribute('aria-expanded', 'true')
    await expect(chargeItem).toBeVisible()
  })

  test('supports keyboard tab navigation and honors the Checks naming preference @a11y @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')

    const detailTab = page.getByRole('tab', { name: 'Detail' })
    const pipelineTab = page.getByRole('tab', { name: 'Pipeline' })
    await detailTab.focus()
    await page.keyboard.press('ArrowRight')
    await expect(pipelineTab).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(pipelineTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()

    // Switch preference to Checks in Appearance settings.
    const url = new URL(page.url())
    url.searchParams.set('settings', 'appearance')
    await page.goto(url.toString())
    const dialog = settingsDialog(page)
    await dialog.getByRole('radio', { name: 'Checks' }).check()
    await expect(dialog.getByText('Checks · 4 passed')).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(page.getByRole('tab', { name: 'Checks' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('heading', { name: 'Checks', exact: true })).toBeVisible()
  })

  test('tabs, status bar, and file tree fit a phone screen without sideways scrolling @mobile', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')

    const statusBar = page.getByRole('region', { name: 'Merge status' })
    const tabList = page.getByRole('tablist')
    await expect(statusBar).toBeVisible()
    expect((await statusBar.boundingBox())!.y).toBeLessThan((await tabList.boundingBox())!.y)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await openPullTab(page, 'Pipeline')
    await expect(page.getByRole('region', { name: 'Pipeline' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await openPullTab(page, 'Changes')
    const tree = page.getByRole('tree', { name: 'Changed files tree' })
    await expect(tree).toBeVisible()
    await expect(tree.locator('[data-slot="file-tree-file"]').filter({ hasText: 'charge.ts' })).toContainText('+14')
    await expect(tree.locator('[data-slot="file-tree-file"]').filter({ hasText: 'charge.ts' })).toContainText('−3')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
