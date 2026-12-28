import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { sidebarToggle } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'Mock mode exercises the search dialog and server search contract locally.')

async function seedSearchData(page: Page, { workspaceId, userId = 'mock-e2e-admin', role = 'owner' }: { workspaceId: string; userId?: string; role?: 'owner' | 'security_admin' | 'reviewer' }) {
  const now = new Date().toISOString()
  await page.evaluate(({ wsId, uid, memberRole, ts }) => {
    const policies = [
      { id: 'pol-refund-1', workspaceId: wsId, name: 'Customer refunds over $500', description: 'Approval before refunding large orders', labels: ['refund', 'money'], severity: 'high', status: 'pending', effectiveFrom: null, effectiveUntil: null, ownerId: uid, createdBy: 'Alex Admin', createdAt: ts, updatedAt: ts, version: 1, submittedBy: uid, submittedAt: ts },
      { id: 'pol-refund-2', workspaceId: wsId, name: 'Refund wording for late parcels', description: 'Keep delivery refund messages plain', labels: ['refund'], severity: 'medium', status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: uid, createdBy: 'Alex Admin', createdAt: ts, updatedAt: ts, version: 1, submittedBy: null, submittedAt: null },
      { id: 'pol-refund-3', workspaceId: wsId, name: 'Refunds paid in cash', description: 'Require a receipt', labels: ['money'], severity: 'low', status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: uid, createdBy: 'Alex Admin', createdAt: ts, updatedAt: ts, version: 1, submittedBy: null, submittedAt: null },
      { id: 'pol-refund-4', workspaceId: wsId, name: 'Refund escalation path', description: 'Escalate disputes after 7 days', labels: ['refund'], severity: 'medium', status: 'draft', effectiveFrom: null, effectiveUntil: null, ownerId: uid, createdBy: 'Alex Admin', createdAt: ts, updatedAt: ts, version: 1, submittedBy: null, submittedAt: null },
    ]
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify(policies))

    const wsData = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}')
    if (memberRole === 'owner') {
      wsData.members.push(
        { id: 'mem-priya', workspaceId: wsId, userId: 'u-priya', email: 'priya@example.com', name: 'Priya Refund', role: 'security_admin', status: 'active', isDefault: false, createdAt: ts },
      )
      localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(wsData))
    }

    const repos = {
      [wsId]: {
        connection: {
          id: 'conn-1',
          workspaceId: wsId,
          provider: 'github',
          installationId: 123,
          accountLogin: 'acme-labs',
          accountType: 'Organization',
          status: 'active',
          connectedAt: ts,
          lastSyncedAt: ts,
          syncError: null,
          manageUrl: 'https://github.com/settings/installations/123',
          repositories: [
            { id: 'repo-refund', connectionId: 'conn-1', provider: 'github', owner: 'acme-labs', name: 'refunds-agent', fullName: 'acme-labs/refunds-agent', url: 'https://github.com/acme-labs/refunds-agent', defaultBranch: 'main', isPrivate: true, description: 'Refund helper', language: 'TypeScript', starsCount: 1, forksCount: 0, visibility: 'private', updatedAt: ts, isLinked: true, syncStatus: 'succeeded', syncError: null, lastSyncedAt: ts, openRequestCount: 2 },
          ],
        },
        requests: [
          { id: 'pr-88', workspaceId: wsId, repositoryId: 'repo-refund', repositoryFullName: 'acme-labs/refunds-agent', provider: 'github', number: 88, title: 'Shorten the refund greeting', description: '', url: 'https://github.com/acme-labs/refunds-agent/pull/88', state: 'open', isDraft: false, author: { login: 'priya', avatarUrl: null }, sourceBranch: 'feat/refund', targetBranch: 'main', headSha: 'abc', baseSha: 'def', fileSummary: { added: 1, modified: 0, removed: 0, renamed: 0, additions: 1, deletions: 0, total: 1 }, createdAt: ts, updatedAt: ts, checksState: null, closedAt: null, mergedAt: null, lastSyncedAt: ts, files: [] },
          { id: 'pr-214', workspaceId: wsId, repositoryId: 'repo-refund', repositoryFullName: 'acme-labs/refunds-agent', provider: 'github', number: 214, title: 'Let the refund skill read order history', description: '', url: 'https://github.com/acme-labs/refunds-agent/pull/214', state: 'open', isDraft: false, author: { login: 'mint', avatarUrl: null }, sourceBranch: 'feat/history', targetBranch: 'main', headSha: 'abc', baseSha: 'def', fileSummary: { added: 1, modified: 0, removed: 0, renamed: 0, additions: 1, deletions: 0, total: 1 }, createdAt: ts, updatedAt: ts, checksState: null, closedAt: null, mergedAt: null, lastSyncedAt: ts, files: [] },
        ],
        syncCount: 1,
      },
    }
    localStorage.setItem('policy-desk.repositories.v2', JSON.stringify(repos))

    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000 - 60_000).toISOString()
    const reviews = {
      reviews: {
        [wsId]: [
          { id: 'rev-214', workspace_id: wsId, repository_id: 'repo-refund', pr_number: 214, scan_run_id: 'scan-1', decision_scan_run_id: null, assignee_id: uid, suggested_severity: 'high', decision: null, risk_type_keys: [], severity: null, reason: null, risk_type_version: null, revision: 0, decided_by: null, decided_at: null, superseded_at: null, created_at: threeDaysAgo, pr_title: 'Let the refund skill read order history' },
        ],
      },
      events: {},
      catalogue: {},
      seeded: { [wsId]: true },
      nextEvent: 1,
    }
    localStorage.setItem('policy-desk.scan-reviews.v1', JSON.stringify(reviews))
  }, { wsId: workspaceId, uid: userId, memberRole: role, ts: now })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
}

test.describe('Search everything', () => {
  test('opens with Cmd/Ctrl+K, shows first-time hint, and never mentions AI checks @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: 'Search Zentra' })).toBeFocused()
    await expect(dialog.locator('.workspace-search-first')).toContainText('Find policies, pull requests, reviews, repositories, settings and help.')
    await expect(dialog).not.toContainText(/ai checks/i)
    expect((await new AxeBuilder({ page }).include('.workspace-search-dialog').withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])
  })

  test('groups results, limits each group to 3 with Show more, and announces result count @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await seedSearchData(page, { workspaceId })
    // Visit repositories and members pages once so they are in the browser cache (no extra API calls from search).
    await page.goto(`/${workspaceId}/repositories?view=repositories`)
    await expect(page.getByText('refunds-agent')).toBeVisible()
    await page.goto(`/${workspaceId}/workspace-management?section=members`)
    await expect(page.getByText('Priya Refund')).toBeVisible()
    await page.goto(`/${workspaceId}/policies`)
    await expect(page.getByText('Customer refunds over $500')).toBeVisible()

    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('refund')

    // Policies group ranks prefix matches first, capped at 3 with "Show 1 more".
    await expect(dialog.getByRole('option', { name: /Refund wording for late parcels/ })).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Customer refunds over \$500/ })).toHaveCount(0)
    const showMore = dialog.getByRole('option', { name: 'Show 1 more' })
    await expect(showMore).toBeVisible()
    await showMore.click()
    await expect(dialog.getByRole('option', { name: /Customer refunds over \$500/ })).toBeVisible()

    // Pull requests, security reviews, repositories, and members all appear with status icons and waiting age.
    const prOption = dialog.getByRole('option', { name: /Shorten the refund greeting/ })
    await expect(prOption).toBeVisible()
    await expect(prOption.locator('.workspace-search-status svg')).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Waiting, 3 days/ }).locator('.workspace-search-status svg')).toBeVisible()
    await expect(dialog.getByRole('option', { name: /refunds-agent/ }).first()).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Priya Refund/ })).toBeVisible()
    await expect(dialog.locator('.workspace-search-footer')).toContainText('to move')
    await expect(dialog.locator('.workspace-search-footer')).toContainText('to open')
    await expect(dialog.locator('.workspace-search-footer')).toContainText('to open in a new tab')
    await expect(dialog.getByText(/\d+ results?/).first()).toBeVisible()

    // Policy matched in the title has no second line; matched only by label shows the label line.
    const titleMatchedPolicy = dialog.getByRole('option', { name: /Refund wording for late parcels/ })
    await expect(titleMatchedPolicy.locator('small')).toHaveCount(0)
    await input.fill('money')
    const labelMatchedPolicy = dialog.getByRole('option', { name: /Refunds paid in cash/ })
    await expect(labelMatchedPolicy.locator('small')).toContainText('money')
  })

  test('moves with arrows, opens with Enter, clears then closes with Esc, and returns focus @a11y', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await seedSearchData(page, { workspaceId })
    const opener = page.getByRole('button', { name: 'Search Zentra' })
    await opener.click()

    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('refund')
    await expect(dialog.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')

    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true')

    // First Esc clears query and keeps dialog open.
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(input).toHaveValue('')

    // Second Esc closes dialog and returns focus to opener.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
  })

  test('shows loading skeleton and retry on server failure while keeping browser results @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await seedSearchData(page, { workspaceId })

    await page.evaluate(() => sessionStorage.setItem('mock-delay:workspace-search', '1200'))
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('refund')

    // Local policy results appear while server search is still running.
    await expect(dialog.getByRole('option', { name: /Refund wording for late parcels/ })).toBeVisible()
    await expect(dialog.locator('.workspace-search-skeletons')).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Shorten the refund greeting/ })).toBeVisible({ timeout: 5000 })

    // Simulate server failure; browser results stay and Try again recovers.
    await page.evaluate(() => {
      sessionStorage.removeItem('mock-delay:workspace-search')
      sessionStorage.setItem('mock-fail:workspace-search', '1')
    })
    await input.fill('refunds')
    await expect(dialog.getByRole('alert')).toContainText('Pull requests and reviews could not be searched.')
    await expect(dialog.getByRole('option', { name: /Refunds paid in cash/ })).toBeVisible()

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:workspace-search'))
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
  })

  test('renders no-result state safely as plain text @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const payload = '<img src=x onerror=alert(1)>'
    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill(payload)
    await expect(dialog.getByRole('heading', { name: `Nothing matches “${payload}”` })).toBeVisible()
    await expect(dialog.locator('img')).toHaveCount(0)
  })

  test('records Opened lately items, clears them, and drops them after sign-out @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await seedSearchData(page, { workspaceId })

    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('Customer refunds')
    await dialog.getByRole('option', { name: /Customer refunds over \$500/ }).click()
    await expect(page).toHaveURL(/\/policies\/pol-refund-1$/)

    // Reopen search with empty query -> shows Opened lately.
    await page.keyboard.press('ControlOrMeta+k')
    await expect(dialog.getByText('Opened lately')).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Customer refunds over \$500/ })).toBeVisible()

    // Clear removes recent items.
    await dialog.getByRole('button', { name: 'Clear' }).click()
    await expect(dialog.getByText('Opened lately')).toHaveCount(0)

    // Record another item, then sign out -> recent items are wiped from browser storage.
    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('Customer refunds')
    await dialog.getByRole('option', { name: /Customer refunds over \$500/ }).click()
    await expect(page).toHaveURL(/\/policies\/pol-refund-1$/)
    expect(await page.evaluate(() => localStorage.getItem('zentra.search.recent.v1'))).not.toBeNull()

    await page.getByRole('button', { name: 'Account menu, Alex Admin' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)
    expect(await page.evaluate(() => localStorage.getItem('zentra.search.recent.v1'))).toBeNull()
  })

  test('cancels stale server responses and never shows results from an older query @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await seedSearchData(page, { workspaceId })

    await page.evaluate(() => sessionStorage.setItem('mock-delay:workspace-search', '350'))
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('greeting')
    await expect(dialog.locator('.workspace-search-skeletons')).toBeVisible()
    await input.fill('history')
    await expect(dialog.getByRole('option', { name: /Let the refund skill read order history/ }).first()).toBeVisible({ timeout: 3000 })
    await expect(dialog.getByRole('option', { name: /Shorten the refund greeting/ })).toHaveCount(0)
  })

  test('shows Administration settings only to the platform owner @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('maintenance')
    await expect(dialog.getByRole('option', { name: /Maintenance/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await page.evaluate(() => localStorage.setItem('zentra.mock.setup.owner', 'mock-e2e-admin'))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('maintenance')
    await expect(dialog.getByRole('option', { name: /Maintenance/ }).first()).toBeVisible()
  })

  test('passes accessibility in dark mode @a11y', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { theme: 'dark' })
    await seedSearchData(page, { workspaceId })
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('refund')
    await expect(dialog.getByRole('option', { name: /Refund wording for late parcels/ })).toBeVisible()
    expect((await new AxeBuilder({ page }).include('.workspace-search-dialog').withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])
  })

  test('hides reviews, members, workspace settings, and admin items from a reviewer @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { role: 'reviewer' })
    await seedSearchData(page, { workspaceId, role: 'reviewer' })

    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    await expect(dialog.locator('.workspace-search-first')).toContainText('Find policies, pull requests, repositories, settings and help.')
    await expect(dialog).not.toContainText(/reviews/i)

    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('refund')
    await expect(dialog.getByRole('option', { name: /Refund wording for late parcels/ })).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Shorten the refund greeting/ })).toBeVisible()
    await expect(dialog.getByText('Security reviews')).toHaveCount(0)
    await expect(dialog.getByText('Members')).toHaveCount(0)

    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('maintenance')
    await expect(dialog.getByRole('option', { name: /Maintenance/ })).toHaveCount(0)
  })

  test('prunes stored Opened lately items for a lowered role or lost workspace @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { role: 'reviewer' })
    await page.evaluate((wsId) => {
      localStorage.setItem('zentra.search.recent.v1', JSON.stringify({
        version: 1,
        ownerUserId: 'mock-e2e-admin',
        workspaces: {
          [wsId]: [
            { id: 'rev-1', group: 'reviews', title: 'Private review', subtitle: 'repo #1', to: '/security-reviews/rev-1', icon: 'review', requiredPermission: 'reviewScans' },
            { id: 'pol-1', group: 'policies', title: 'Allowed policy', subtitle: '', to: '/policies/pol-1', icon: 'policy' },
          ],
          'lost-workspace-id': [
            { id: 'pol-lost', group: 'policies', title: 'Removed workspace title', subtitle: '', to: '/policies/pol-lost', icon: 'policy' },
          ],
        },
      }))
    }, workspaceId)

    await page.reload()
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await expect.poll(async () => {
      return page.evaluate((wsId) => {
        const stored = JSON.parse(localStorage.getItem('zentra.search.recent.v1') ?? 'null') as { workspaces?: Record<string, Array<{ id: string }>> } | null
        return {
          keys: Object.keys(stored?.workspaces ?? {}),
          ids: (stored?.workspaces?.[wsId] ?? []).map((item) => item.id),
        }
      }, workspaceId)
    }).toEqual({ keys: [workspaceId], ids: ['pol-1'] })
  })

  test('finds policies and repositories on a fresh load from another page as a reviewer @regression', async ({ page }) => {
    const reviewer = await openMockWorkspace(page, { role: 'reviewer', path: '/repositories' })
    await seedSearchData(page, { workspaceId: reviewer.workspaceId, role: 'reviewer' })
    await page.goto(`/${reviewer.workspaceId}/repositories`)
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('Refund wording')
    await expect(dialog.getByRole('option', { name: /Refund wording for late parcels/ })).toBeVisible()

    // Reload directly on /policies and find a repository without visiting /repositories.
    await page.goto(`/${reviewer.workspaceId}/policies`)
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    await input.fill('refunds-agent')
    await expect(dialog.getByRole('option', { name: /refunds-agent/ }).first()).toBeVisible()
  })

  test('finds members on a fresh load from another page and holds back empty state on local error @regression', async ({ page }) => {
    const owner = await openMockWorkspace(page, { role: 'owner', path: '/policies' })
    await seedSearchData(page, { workspaceId: owner.workspaceId, role: 'owner' })
    await page.goto(`/${owner.workspaceId}/policies`)
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('Priya Refund')
    await expect(dialog.getByRole('option', { name: /Priya Refund/ })).toBeVisible()

    // Failed local query holds back "Nothing matches" and offers Try again.
    await page.goto(`/${owner.workspaceId}/repositories`)
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await page.keyboard.press('ControlOrMeta+k')
    await input.fill('zzzz-not-anywhere')
    await expect(dialog.getByRole('alert')).toBeVisible()
    await expect(dialog.getByRole('heading', { name: /Nothing matches/ })).toHaveCount(0)
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policies'))
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await expect(dialog.getByRole('heading', { name: /Nothing matches “zzzz-not-anywhere”/ })).toBeVisible()
  })

  test('keeps existing URL parameters when opening a settings result @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '/workspace-management?section=members' })
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=members$`))

    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    await dialog.getByRole('combobox', { name: 'Search Zentra' }).fill('Appearance')
    await dialog.getByRole('option', { name: /Appearance/ }).first().click()

    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=members&settings=appearance$`))
  })

  test('ignores Enter during IME composition and caps counted results to what can be shown @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await page.evaluate((wsId) => {
      const ts = new Date().toISOString()
      const policies = Array.from({ length: 11 }, (_, idx) => ({
        id: `pol-alpha-${idx + 1}`,
        workspaceId: wsId,
        name: `Alpha rule ${String(idx + 1).padStart(2, '0')}`,
        description: '',
        labels: [],
        severity: 'low',
        status: 'active',
        effectiveFrom: null,
        effectiveUntil: null,
        ownerId: 'mock-e2e-admin',
        createdBy: 'Alex Admin',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
        submittedBy: null,
        submittedAt: null,
      }))
      localStorage.setItem('policy-desk.policies.v2', JSON.stringify(policies))
    }, workspaceId)
    await page.reload()
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()

    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    const input = dialog.getByRole('combobox', { name: 'Search Zentra' })
    await input.fill('Alpha')
    await expect(dialog.getByRole('option', { name: /Alpha rule 01/ })).toBeVisible()

    // Footer count and Show more match the 9-per-group cap (never 11).
    await expect(dialog.locator('.workspace-search-count')).toHaveText('9 results')
    await expect(dialog.getByRole('option', { name: 'Show 6 more' })).toBeVisible()

    // Enter while composing in an IME must NOT open the active result.
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
    await expect(dialog).toBeVisible()
    await expect(page).not.toHaveURL(/\/policies\/pol-alpha-/)
  })

  test('opens full screen on a 390px phone with Cancel button and passes accessibility @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page)

    const topbarSearch = page.getByRole('button', { name: 'Search Zentra' })
    await topbarSearch.click()
    const dialog = page.getByRole('dialog', { name: 'Search Zentra' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveCSS('opacity', '1')
    const box = (await dialog.boundingBox())!
    expect(Math.round(box.width)).toBe(390)
    expect(Math.round(box.height)).toBe(844)

    const cancel = dialog.getByRole('button', { name: 'Cancel' })
    await expect(cancel).toBeVisible()
    expect((await cancel.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect((await new AxeBuilder({ page }).include('.workspace-search-dialog').withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

    await cancel.click()
    await expect(dialog).toHaveCount(0)
    await expect(topbarSearch).toBeFocused()
    await expect(sidebarToggle(page)).toBeVisible()
  })
})
