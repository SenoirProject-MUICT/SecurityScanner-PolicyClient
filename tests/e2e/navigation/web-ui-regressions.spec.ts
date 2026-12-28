import type { Page } from '@playwright/test'
import { expect, test, uniqueId } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink, sidebarToggle, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Runs against the mock client.')

async function seedMockSession(page: Page, options: {
  user?: { id: string; name: string; email: string }
  workspaces: Array<{ id: string; name: string; createdAt?: string; policyReviewEnabled?: boolean }>
  members?: Array<{ id: string; workspaceId: string; userId: string; email: string; name: string; role: 'owner' | 'security_admin' | 'reviewer'; status: 'active' | 'disabled' | 'invited'; isDefault: boolean; createdAt: string }>
  policies?: Array<Record<string, unknown>>
  labels?: Array<Record<string, unknown>>
  path?: string
}) {
  const now = new Date().toISOString()
  const user = options.user ?? { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com' }
  const workspaces = options.workspaces.map((ws) => ({ createdAt: now, ...ws }))
  const members = options.members ?? workspaces.map((ws, index) => ({
    id: `membership-${ws.id}`,
    workspaceId: ws.id,
    userId: user.id,
    email: user.email,
    name: user.name,
    role: 'owner' as const,
    status: 'active' as const,
    isDefault: index === 0,
    createdAt: now,
  }))
  await page.addInitScript((seed) => {
    if (sessionStorage.getItem('e2e-seeded')) return
    localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify(seed.user))
    localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify({ workspaces: seed.workspaces, members: seed.members, joinCodes: [] }))
    if (seed.policies) localStorage.setItem('policy-desk.policies.v2', JSON.stringify(seed.policies))
    if (seed.labels) localStorage.setItem('policy-desk.labels.v1', JSON.stringify(seed.labels))
    sessionStorage.setItem('e2e-seeded', '1')
  }, { user, workspaces, members, policies: options.policies, labels: options.labels })
  await page.goto(options.path ?? `/${workspaces[0].id}`)
}

test.describe('load error states', () => {
  test('labels page shows an error state with retry instead of empty state @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    await page.addInitScript(() => {
      const originalSetItem = Storage.prototype.setItem
      ;(window as unknown as { __failLabelsSave?: boolean }).__failLabelsSave = true
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'policy-desk.labels.v1' && (window as unknown as { __failLabelsSave?: boolean }).__failLabelsSave) {
          throw new Error('Simulated storage failure')
        }
        return originalSetItem.call(this, key, value)
      }
    })
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Error Space' }],
      path: `/${workspaceId}/labels`,
    })

    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByText('No labels yet')).toHaveCount(0)
    await expect(page.locator('.main-page-count')).toHaveText('—')
    const retry = page.getByRole('button', { name: 'Try again' })
    await expect(retry).toBeVisible()

    await page.evaluate(() => { (window as unknown as { __failLabelsSave?: boolean }).__failLabelsSave = false })
    await retry.click()
    await expect(page.getByRole('list', { name: 'Labels' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('policies and overview pages show error states with retry instead of empty data @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    const now = new Date().toISOString()
    await page.addInitScript(() => {
      const originalSetItem = Storage.prototype.setItem
      ;(window as unknown as { __failPoliciesSave?: boolean }).__failPoliciesSave = true
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'policy-desk.policies.v2' && sessionStorage.getItem('e2e-seeded') === '1' && (window as unknown as { __failPoliciesSave?: boolean }).__failPoliciesSave) {
          throw new Error('Simulated storage failure')
        }
        return originalSetItem.call(this, key, value)
      }
    })
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Error Space', policyReviewEnabled: false }],
      // A pending policy with review disabled triggers a write during list(), which fails while __failPoliciesSave is true.
      policies: [{
        id: 'pending-policy-1', workspaceId, name: 'Pending policy', description: 'Needs review',
        labels: [], status: 'pending', effectiveFrom: null, effectiveUntil: null,
        ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now, updatedAt: now, version: 1,
        submittedBy: 'mock-e2e-admin', submittedAt: now,
      }],
      path: `/${workspaceId}/policies`,
    })

    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByText('Your library is ready')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Create first policy' })).toHaveCount(0)
    await expect(page.locator('.main-page-count')).toContainText('—')
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()

    // Check Overview while policy load is still failing.
    await navLink(page, 'Overview').click()
    await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible()
    await expect(page.locator('.ov-policies')).toContainText('Policies could not load.')
    await expect(page.getByText('No policies yet')).toHaveCount(0)
    const retryOverview = page.locator('.ov-policies').getByRole('button', { name: 'Try again' })
    await expect(retryOverview).toBeVisible()

    await page.evaluate(() => { (window as unknown as { __failPoliciesSave?: boolean }).__failPoliciesSave = false })
    await retryOverview.click()
    await expect(page.locator('.ov-policies h2')).toContainText('1')
    await expect(page.locator('.overview-page')).not.toContainText(/AI checks/i)
  })
})

test.describe('workspace access loss', () => {
  // Any request still running would notice an earlier change and leave the page before the click
  // lands, so access is taken away by the click itself, ahead of the app's own handlers.
  test('deactivated member leaves the workspace and sees access disabled @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Team Space' }],
      path: `/${workspaceId}`,
    })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)

    // Deactivate the member behind the scenes.
    await page.evaluate(() => {
      window.addEventListener('click', () => {
        const data = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}') as { members: Array<{ status: string }> }
        data.members.forEach((m) => { m.status = 'disabled' })
        localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(data))
      }, { capture: true, once: true })
    })

    await navLink(page, 'Labels').click()
    await expect(page.getByRole('heading', { name: 'Access is disabled' })).toBeVisible()

    // Once an admin reactivates the member, checking again brings them back.
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}') as { members: Array<{ status: string }> }
      data.members.forEach((m) => { m.status = 'active' })
      localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(data))
    })
    await page.getByRole('button', { name: 'Check access' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Labels' })).toBeVisible()
  })

  test('deleted workspace leaves the app and shows the workspace picker with notice @regression', async ({ page }) => {
    const ws1 = `mock-workspace-${uniqueId()}`
    const ws2 = `mock-workspace-${uniqueId()}`
    await seedMockSession(page, {
      workspaces: [
        { id: ws1, name: 'Deleted Space' },
        { id: ws2, name: 'Remaining Space' },
      ],
      path: `/${ws1}`,
    })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)

    // Delete ws1 behind the scenes.
    await page.evaluate((deletedId) => {
      window.addEventListener('click', () => {
        const data = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}') as { workspaces: Array<{ id: string }>; members: Array<{ workspaceId: string }> }
        data.workspaces = data.workspaces.filter((w) => w.id !== deletedId)
        data.members = data.members.filter((m) => m.workspaceId !== deletedId)
        localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(data))
      }, { capture: true, once: true })
    }, ws1)

    await navLink(page, 'Labels').click()
    await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
  })

  test('failed background workspace refetch keeps the user on their current page @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Transient Space' }],
      path: `/${workspaceId}`,
    })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)

    // Force subsequent listWorkspaces background refetches to throw a transient error while cached workspaces exist.
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}') as { members: Array<{ isDefault: boolean }> }
      data.members.forEach((m) => { m.isDefault = false })
      localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(data))
      const originalSetItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'policy-desk.mock-workspaces.v1') throw new Error('Transient workspace list failure')
        return originalSetItem.call(this, key, value)
      }
    })

    await navLink(page, 'Labels').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Labels' })).toBeVisible()
    // Give background refetch retries time to fail, then confirm the user stays inside the workspace.
    await page.waitForTimeout(400)
    await expect(page.getByRole('heading', { level: 1, name: 'Labels' })).toBeVisible()
    await expect(page.getByRole('heading', { name: /couldn’t load your workspaces/i })).toHaveCount(0)
  })
})

test.describe('policies library and search', () => {
  test('label named "All labels" does not trap keyboard navigation in label filter @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    const now = new Date().toISOString()
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Filter Space' }],
      policies: [{
        id: 'lbl-policy', workspaceId, name: 'Labeled policy', description: 'Sample.',
        labels: ['Security'], status: 'draft', effectiveFrom: null, effectiveUntil: null,
        ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now, updatedAt: now,
        version: 1, submittedBy: null, submittedAt: null,
      }],
      labels: [
        { id: 'lbl-all', workspaceId, name: 'All labels', ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now },
        { id: 'lbl-sec', workspaceId, name: 'Security', ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now },
      ],
      path: `/${workspaceId}/policies`,
    })

    await page.getByRole('button', { name: /^Filter/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter' })
    const allOption = sheet.getByRole('checkbox', { name: /All labels/ })
    const secOption = sheet.getByRole('checkbox', { name: /Security/ })
    await expect(allOption).toBeVisible()
    await expect(secOption).toBeVisible()
    await secOption.focus()
    await page.keyboard.press('Enter')
    await expect(secOption).toHaveAttribute('aria-checked', 'true')
    await expect(allOption).toHaveAttribute('aria-checked', 'false')
  })

  test('policy list preserves sort and filter after opening a policy and going back @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    const now = Date.now()
    const policies = Array.from({ length: 10 }, (_, index) => ({
      id: `pol-${index + 1}`,
      workspaceId,
      name: `Policy item ${String(index + 1).padStart(2, '0')}`,
      description: `Summary ${index + 1}`,
      labels: [],
      status: 'active',
      effectiveFrom: null,
      effectiveUntil: null,
      ownerId: 'mock-e2e-admin',
      createdBy: 'Alex Admin',
      createdAt: new Date(now - index * 60_000).toISOString(),
      updatedAt: new Date(now - index * 60_000).toISOString(),
      version: 1,
      submittedBy: null,
      submittedAt: null,
    }))
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Paged Space' }],
      policies,
      path: `/${workspaceId}/policies?sort=name-asc`,
    })

    await expect(page.getByRole('link', { name: 'Policy item 09' })).toBeVisible()
    await expect(page).toHaveURL(/sort=name-asc/)

    // Open a policy, then verify browser Back preserves sort state.
    await page.getByRole('link', { name: 'Policy item 09' }).click()
    await expect(page).toHaveURL(/\/policies\/pol-9$/)
    await page.goBack()
    await expect(page).toHaveURL(/sort=name-asc/)
    await expect(page.getByRole('button', { name: /Name A–Z/ })).toBeVisible()
  })

  test('closing command search with Cmd/Ctrl+K clears the query @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.keyboard.press('Control+k')
    const input = page.getByPlaceholder('Search policies and labels…')
    await expect(input).toBeVisible()
    await input.fill('security')
    await expect(input).toHaveValue('security')

    await page.keyboard.press('Control+k')
    await expect(input).toBeHidden()

    await page.keyboard.press('Control+k')
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('')
  })
})

test.describe('workspace switching, initials, and menu layout', () => {
  test('switching workspace from policy detail or pull request detail routes to the list page @regression', async ({ page }) => {
    const ws1 = `mock-workspace-${uniqueId()}`
    const ws2 = `mock-workspace-${uniqueId()}`
    const now = new Date().toISOString()
    await seedMockSession(page, {
      workspaces: [
        { id: ws1, name: 'Alpha Space' },
        { id: ws2, name: 'Beta Space' },
      ],
      policies: [{
        id: 'pol-alpha', workspaceId: ws1, name: 'Alpha policy', description: 'Only in Alpha',
        labels: [], status: 'active', effectiveFrom: null, effectiveUntil: null,
        ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now, updatedAt: now, version: 1,
        submittedBy: null, submittedAt: null,
      }],
      path: `/${ws1}/policies/pol-alpha`,
    })
    await expect(page.getByRole('heading', { name: 'Alpha policy' })).toBeVisible()

    await workspaceMenuButton(page).click()
    await page.getByRole('menuitemradio', { name: /Beta Space/ }).click()
    await expect(page).toHaveURL(new RegExp(`/${ws2}/policies$`))
    await expect(page.getByText('Policy not found')).toHaveCount(0)

    // Now test switching from a pull request detail URL.
    await page.goto(`/${ws1}/repositories/repo-1/pr-1`)
    await workspaceMenuButton(page).click()
    await page.getByRole('menuitemradio', { name: /Beta Space/ }).click()
    await expect(page).toHaveURL(new RegExp(`/${ws2}/repositories$`))
    await expect(page.getByText(/could not be found/i)).toHaveCount(0)
  })

  test('emoji-first workspace and user names render intact initials without replacement characters @regression', async ({ page }) => {
    const workspaceId = `mock-workspace-${uniqueId()}`
    await seedMockSession(page, {
      user: { id: 'mock-e2e-emoji', name: '🦊 Fox 🔥', email: 'fox@example.com' },
      workspaces: [{ id: workspaceId, name: '🚀 ทีมวิศวกรรม' }],
      path: `/${workspaceId}`,
    })

    const tileText = await page.locator('.shell-workspace-trigger .ui-avatar').innerText()
    expect(tileText).not.toContain('\uFFFD')
    expect(tileText).toContain('🚀')

    await page.goto('/')
    const avatarText = await page.locator('.shell-profile-trigger .ui-avatar').first().innerText()
    expect(avatarText).not.toContain('\uFFFD')
    expect(avatarText).toContain('🦊')
  })

  test('long workspace name in workspace switcher dropdown has vertical padding @regression', async ({ page }) => {
    const ws1 = `mock-workspace-${uniqueId()}`
    const ws2 = `mock-workspace-${uniqueId()}`
    await seedMockSession(page, {
      workspaces: [
        { id: ws1, name: 'Short Space' },
        { id: ws2, name: 'Enterprise Security Policy Governance Workspace With Very Long Name' },
      ],
      path: `/${ws1}`,
    })

    await workspaceMenuButton(page).click()
    const longItem = page.getByRole('menuitemradio', { name: /Enterprise Security Policy Governance/ })
    await expect(longItem).toBeVisible()
    const metrics = await longItem.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        paddingTop: parseFloat(style.paddingTop),
        paddingBottom: parseFloat(style.paddingBottom),
        lineHeight: parseFloat(style.lineHeight),
        fontSize: parseFloat(style.fontSize),
      }
    })
    expect(metrics.paddingTop).toBeGreaterThanOrEqual(4)
    expect(metrics.paddingBottom).toBeGreaterThanOrEqual(4)
    expect(metrics.lineHeight / metrics.fontSize).toBeGreaterThanOrEqual(1.25)
  })
})

test.describe('mobile drawer and 320px top bar', () => {
  test('phone drawer closes when tapping the current page link @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await navLink(page, 'Overview').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('top bar stays on a single row at 320px width with longer workspace name @mobile @regression', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 780 })
    const workspaceId = `mock-workspace-${uniqueId()}`
    await seedMockSession(page, {
      workspaces: [{ id: workspaceId, name: 'Demo space' }],
      path: `/${workspaceId}/workspace-management`,
    })
    await expect(sidebarToggle(page)).toBeVisible()
    const topbarHeight = await page.locator('.app-panel > .topbar').evaluate((el) => el.getBoundingClientRect().height)
    expect(topbarHeight).toBeLessThanOrEqual(60)
  })
})
