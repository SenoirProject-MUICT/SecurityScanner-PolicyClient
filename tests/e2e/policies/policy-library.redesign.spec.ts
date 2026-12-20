import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

test.describe('policy library redesign', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('All policies and Your turn tabs show counts, reasons, and all-caught-up state @smoke @regression', async ({ team }) => {
    await team.setReview(true)
    const pendingId = await team.createPolicy('admin', 'Needs approval rule', 'publish')
    await team.createPolicy('admin', 'Quiet draft rule', 'draft')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)

    await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
    const allTab = page.getByRole('button', { name: 'All policies' })
    const turnTab = page.getByRole('button', { name: /Your turn/ })
    await expect(allTab).toHaveAttribute('aria-current', 'page')
    await expect(turnTab).toContainText('1')

    await expect(page.getByRole('link', { name: 'Needs approval rule' })).toContainText('Your turn: approve v1')
    await expect(page.getByRole('link', { name: 'Quiet draft rule' })).toContainText('No policy text yet.')

    await turnTab.click()
    await expect(page).toHaveURL(/tab=turn/)
    await expect(page.getByRole('link', { name: 'Needs approval rule' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Quiet draft rule' })).toHaveCount(0)

    // Reloading preserves the Your turn tab from the URL.
    await page.reload()
    await expect(page.getByRole('button', { name: /Your turn/ })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: 'Needs approval rule' })).toBeVisible()

    // Clearing the pending policy shows the caught-up state.
    await page.evaluate(([key, id]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string; status: string }[]
      localStorage.setItem(key as string, JSON.stringify(policies.map((p) => p.id === id ? { ...p, status: 'draft' } : p)))
    }, [mockKeys.policies, pendingId] as const)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'You’re all caught up' })).toBeVisible()
    await page.getByRole('button', { name: 'See all policies' }).click()
    await expect(page).not.toHaveURL(/tab=turn/)
  })

  test('reviewer never sees the Your turn tab or New policy button @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Visible to reviewer', 'draft')
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/policies`)

    await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Visible to reviewer' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Your turn/ })).toHaveCount(0)
    await expect(page.getByRole('main').getByRole('button', { name: 'New policy' })).toHaveCount(0)
  })

  test('filter sheet filters by label and author, shows former member role, and persists in URL @regression', async ({ team }) => {
    const idA = await team.createPolicy('admin', 'Alpha secrets', 'draft')
    const idB = await team.createPolicy('admin', 'Beta transport', 'draft')
    const page = await team.as('admin')
    await page.evaluate(([key, idA, idB]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const updated = policies.map((p) => {
        if (p.id === idA) {
          return { ...p, labels: ['secrets', 'backend'], ownerId: 'user-a', createdBy: 'Anong Srisuk', createdByRole: 'owner' }
        }
        if (p.id === idB) {
          return { ...p, labels: ['crypto'], ownerId: 'user-gone', createdBy: 'Tanawat Phongphan', createdByRole: null }
        }
        return p
      })
      localStorage.setItem(key as string, JSON.stringify(updated))
    }, [mockKeys.policies, idA, idB] as const)

    await page.goto(`/${team.workspaceId}/policies`)
    await expect(page.getByRole('link', { name: 'Beta transport' })).toContainText('Former member')
    await expect(page.getByRole('link', { name: 'Alpha secrets' })).toContainText('Owner')

    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter' })
    await sheet.getByRole('checkbox', { name: /secrets/ }).click()
    await sheet.getByRole('checkbox', { name: /Anong Srisuk/ }).click()
    await expect(page).toHaveURL(/label=secrets/)
    await expect(page).toHaveURL(/author=user-a/)
    await sheet.getByRole('button', { name: /Show 1 policy/ }).click()

    await expect(page.getByRole('link', { name: 'Alpha secrets' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Beta transport' })).toHaveCount(0)

    await page.reload()
    await expect(page.getByRole('link', { name: 'Alpha secrets' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Beta transport' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Clear all' }).click()
    await expect(page).not.toHaveURL(/label=|author=/)
    await expect(page.getByRole('link', { name: 'Beta transport' })).toBeVisible()
  })

  test('sort menu updates URL and reorders entries, and / focuses search @regression', async ({ team }) => {
    const idZ = await team.createPolicy('admin', 'Zeta policy', 'draft')
    const idA = await team.createPolicy('admin', 'Alpha policy', 'draft')
    const page = await team.as('admin')
    await page.evaluate(([key, idZ, idA]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const now = Date.now()
      const updated = policies.map((p) => {
        if (p.id === idZ) return { ...p, updatedAt: new Date(now).toISOString() }
        if (p.id === idA) return { ...p, updatedAt: new Date(now - 86_400_000 * 3).toISOString() }
        return p
      })
      localStorage.setItem(key as string, JSON.stringify(updated))
    }, [mockKeys.policies, idZ, idA] as const)

    await page.goto(`/${team.workspaceId}/policies`)
    const titles = page.locator('.policy-entry-title')
    await expect(titles.first()).toHaveText('Zeta policy')

    await page.getByRole('button', { name: /Newest changes/ }).click()
    await page.getByRole('menuitem', { name: 'Name A–Z' }).click()
    await expect(page).toHaveURL(/sort=name-asc/)
    await expect(titles.first()).toHaveText('Alpha policy')

    await page.keyboard.press('/')
    await expect(page.getByRole('textbox', { name: 'Search policies' })).toBeFocused()
  })

  test('300-policy fixture renders progressively with Show more @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.evaluate(([key, wsId]) => {
      const base = Date.now()
      const items = Array.from({ length: 300 }, (_, i) => ({
        id: `bulk-${i}`,
        workspaceId: wsId,
        name: `Policy ${String(i + 1).padStart(3, '0')}`,
        description: `Rule text for policy ${i + 1}.`,
        labels: [i % 2 === 0 ? 'security' : 'backend'],
        status: 'draft',
        effectiveFrom: null,
        effectiveUntil: null,
        ownerId: 'bulk-author',
        createdBy: 'Bulk Author',
        createdByRole: 'security_admin',
        createdAt: new Date(base - i * 1000).toISOString(),
        updatedAt: new Date(base - i * 1000).toISOString(),
        version: 1,
        submittedBy: null,
        submittedAt: null,
      }))
      localStorage.setItem(key as string, JSON.stringify(items))
    }, [mockKeys.policies, team.workspaceId] as const)

    await page.reload()
    await expect(page.getByTestId('policy-library-count')).toContainText('300')
    await expect(page.locator('.policy-entry')).toHaveCount(30)
    await expect(page.getByRole('button', { name: /Show more/ })).toBeVisible()
  })
})
