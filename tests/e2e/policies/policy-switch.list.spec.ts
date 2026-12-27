import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { setMockPolicy } from '../support/policy-detail'

const toggleOf = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('switch', { name: `On or off: ${name}` })

test.describe('policy switch in All policies list', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and request delays')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('shows short word and icon in fixed end spot, with switch only for approved non-ended policies @smoke @regression', async ({ team }) => {
    await team.setReview(true)
    const page = await team.as('admin')

    const rows = [
      { name: 'Active rule', word: 'On', hasSwitch: true, checked: true, changes: { status: 'active', effectiveFrom: null, effectiveUntil: null } },
      { name: 'Off rule', word: 'Off', hasSwitch: true, checked: false, changes: { status: 'inactive', effectiveFrom: null, effectiveUntil: null } },
      { name: 'Future rule', word: /^Starts /, hasSwitch: true, checked: true, changes: { status: 'active', effectiveFrom: '2099-01-01', effectiveUntil: null } },
      { name: 'Ended active rule', word: 'Ended', hasSwitch: false, checked: false, changes: { status: 'active', effectiveFrom: null, effectiveUntil: '2000-01-01' } },
      { name: 'Ended off rule', word: 'Ended', hasSwitch: false, checked: false, changes: { status: 'inactive', effectiveFrom: null, effectiveUntil: '2000-01-01' } },
      { name: 'Draft rule', word: 'Draft', hasSwitch: false, checked: false, changes: { status: 'draft', effectiveFrom: null, effectiveUntil: null } },
      { name: 'Waiting rule', word: 'Waiting', hasSwitch: false, checked: false, changes: { status: 'pending', effectiveFrom: null, effectiveUntil: null } },
      { name: 'Sent back rule', word: 'Sent back', hasSwitch: false, checked: false, changes: { status: 'rejected', effectiveFrom: null, effectiveUntil: null } },
    ] as const

    for (const row of rows) {
      const id = await team.createPolicy('security_admin', row.name, 'draft')
      await setMockPolicy(page, id, row.changes)
    }

    await openPolicies(page, team)

    for (const row of rows) {
      const entry = page.getByRole('link', { name: row.name, exact: true })
      const statusSpot = entry.locator('.policy-entry-status')
      await expect(statusSpot, row.name).toBeVisible()
      await expect(statusSpot.locator('.st-word'), row.name).toContainText(row.word)
      await expect(statusSpot.locator('.policy-status-mark'), row.name).toBeVisible()

      const sw = toggleOf(page, row.name)
      if (row.hasSwitch) {
        await expect(sw, row.name).toBeVisible()
        await expect(sw, row.name).toHaveAttribute('aria-checked', String(row.checked))
      } else {
        await expect(sw, row.name).toHaveCount(0)
      }
    }

    // Ended policy explains why there is no switch.
    const endedWord = page.getByRole('link', { name: 'Ended off rule', exact: true }).locator('.st-word')
    await expect(endedWord).toHaveAttribute('title', 'Edit it to choose a new date.')
  })

  test('clicking a switch toggles immediately without opening the policy @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    const urlBefore = page.url()
    const sw = toggleOf(page, 'Keep secrets out of code')
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await sw.click()

    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByRole('link', { name: 'Keep secrets out of code', exact: true }).locator('.st-word')).toHaveText('Off')
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(page).toHaveURL(urlBefore)
    await expect(page.getByText('Policy turned off')).toBeVisible()

    // Turn back on with the same switch.
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('link', { name: 'Keep secrets out of code', exact: true }).locator('.st-word')).toHaveText('On')
    await expect(page).toHaveURL(urlBefore)

    const stored = await team.policy('Keep secrets out of code')
    expect(stored?.status).toBe('active')
    expect(await team.history(id)).toEqual(['deactivated', 'reactivated'])
  })

  test('the row stays in place after toggling until reload, sort or filter @regression', async ({ team }) => {
    await team.setReview(false)
    const firstId = await team.createPolicy('admin', 'First newest policy', 'publish')
    const secondId = await team.createPolicy('admin', 'Second older policy', 'publish')
    const page = await team.as('admin')

    await page.evaluate(([key, first, second]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const now = Date.now()
      localStorage.setItem(key as string, JSON.stringify(policies.map((p) => {
        if (p.id === first) return { ...p, updatedAt: new Date(now).toISOString() }
        if (p.id === second) return { ...p, updatedAt: new Date(now - 86_400_000 * 3).toISOString() }
        return p
      })))
    }, [mockKeys.policies, firstId, secondId] as const)

    // Filter to On (active) and sort Newest changes.
    await page.goto(`/${team.workspaceId}/policies?status=active`)
    const titles = page.locator('.policy-entry-title')
    await expect(titles).toHaveText(['First newest policy', 'Second older policy'])

    // Turning off the older policy must keep it in the second slot AND visible under the On filter.
    await toggleOf(page, 'Second older policy').click()
    await expect(page.getByRole('link', { name: 'Second older policy', exact: true }).locator('.st-word')).toHaveText('Off')
    await expect(titles).toHaveText(['First newest policy', 'Second older policy'])

    // Sorting again applies the current filter and sort order.
    await page.getByRole('button', { name: /Newest changes/ }).click()
    await page.getByRole('menuitem', { name: 'Name A–Z' }).click()
    await expect(titles).toHaveText(['First newest policy'])

    // Returning to the original sort must NOT bring back the cleared pinned row.
    await page.getByRole('button', { name: /Name A–Z/ }).click()
    await page.getByRole('menuitem', { name: 'Newest changes' }).click()
    await expect(titles).toHaveText(['First newest policy'])

    // Clearing the filter and reloading shows the saved order.
    await page.goto(`/${team.workspaceId}/policies`)
    await expect(titles).toHaveText(['Second older policy', 'First newest policy'])
  })

  test('two rows can be switched at once with independent saving states @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Alpha toggle', 'publish')
    await team.createPolicy('admin', 'Beta toggle', 'publish')
    const page = await team.as('admin')

    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-status', '700'))
    await openPolicies(page, team)

    const swAlpha = toggleOf(page, 'Alpha toggle')
    const swBeta = toggleOf(page, 'Beta toggle')
    const rowAlpha = page.getByRole('link', { name: 'Alpha toggle', exact: true })
    const rowBeta = page.getByRole('link', { name: 'Beta toggle', exact: true })

    await swAlpha.click()
    await swBeta.click()

    await expect(rowAlpha.locator('.st-word')).toHaveText('Turning off…')
    await expect(rowBeta.locator('.st-word')).toHaveText('Turning off…')
    await expect(swAlpha).toBeDisabled()
    await expect(swBeta).toBeDisabled()

    await expect(rowAlpha.locator('.st-word')).toHaveText('Off')
    await expect(rowBeta.locator('.st-word')).toHaveText('Off')
    await expect(swAlpha).toHaveAttribute('aria-checked', 'false')
    await expect(swBeta).toHaveAttribute('aria-checked', 'false')
  })

  test('keeps creator name, role and avatar when status response omits them @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('security_admin', 'Metadata policy', 'publish')
    const page = await team.as('admin')
    const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await setMockPolicy(page, id, {
      createdByName: 'Priya Shah',
      createdByRole: 'security_admin',
      createdByAvatarUrl: avatar,
    })
    await openPolicies(page, team)

    const row = page.getByRole('link', { name: 'Metadata policy', exact: true })
    await expect(row).toContainText('Priya Shah')
    await expect(row).toContainText('Security admin')
    await expect(row.locator('img')).toHaveAttribute('src', avatar)

    // Strip creator fields from the setStatus response (matching the real API) and hold list refetches for 4s
    // so the assertions run against the merged cache before the background refetch completes.
    await page.evaluate(() => {
      sessionStorage.setItem('mock-partial:policy-status', '1')
      sessionStorage.setItem('mock-delay:policies', '4000')
    })

    await toggleOf(page, 'Metadata policy').click()
    await expect(row.locator('.st-word')).toHaveText('Off')
    // Must still show creator metadata immediately from the merged cache before refetch finishes.
    await expect(row).toContainText('Priya Shah', { timeout: 1000 })
    await expect(row).toContainText('Security admin', { timeout: 1000 })
    await expect(row.locator('img')).toHaveAttribute('src', avatar, { timeout: 1000 })
  })

  test('shows Turning off… and disables the switch during the pre-flight refetch, sending only one request @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Slow recheck policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(() => sessionStorage.setItem('mock-delay:policies', '1200'))

    const row = page.getByRole('link', { name: 'Slow recheck policy', exact: true })
    const sw = toggleOf(page, 'Slow recheck policy')

    await sw.click()
    // Must flip to pending straight after the click, before the 1200ms list refetch returns.
    await expect(row.locator('.st-word')).toHaveText('Turning off…', { timeout: 500 })
    await expect(sw).toBeDisabled({ timeout: 500 })

    // A second click while pending must be ignored.
    await sw.click({ force: true })

    await expect(row.locator('.st-word')).toHaveText('Off')
    await expect(sw).toBeEnabled()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-status') ?? '0'))).toBe(1)
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Policy turned off' })).toHaveCount(1)
  })
})
