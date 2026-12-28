import { expect, test } from '../support/fixtures'
import { openOverview, seedOverview, WORKSPACE_ID } from '../support/overview'
import { buildMockSeed, MOCK_KEYS } from '../support/seed-mock'

test.skip(({ mode }) => mode !== 'mock', 'The Overview states are seeded through the mock client.')

test.describe('Overview states', () => {
  test('calm state shows You are up to date when nothing needs attention @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'calm' })

    await expect(page.locator('.ov-hd')).toContainText('Nothing needs you.')
    await expect(page.locator('.ov-needs')).toContainText('You are up to date')
    await expect(page.locator('.ov-waiting')).toContainText('None waiting')
  })

  test('very busy state shows large counts and All 46 repositories link @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'busy' })

    const needs = page.locator('.ov-needs')
    await expect(needs).toContainText('128 security reviews')
    await expect(needs).toContainText('41 pull requests blocked')
    await expect(needs).toContainText('6 scanners need attention')
    await expect(page.locator('.ov-repos')).toContainText('All 46 repositories')
    await expect(page.locator('.ov-waiting')).toContainText('Oldest 26 days')
  })

  test('little data shows scan list instead of chart and single status line for reviews @regression', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const policies = (JSON.parse(seed.storage[MOCK_KEYS.policies]) as Array<Record<string, unknown>>)
      .slice(0, 3)
      .map((item) => ({ ...item, effectiveUntil: null }))
    await openOverview(page, {
      overviewScenario: 'few',
      storage: { [MOCK_KEYS.policies]: JSON.stringify(policies) },
    })

    const scans = page.locator('.ov-scans')
    await expect(scans.locator('.ov-fs > li')).toHaveCount(3)
    await expect(scans.locator('.chart-column')).toHaveCount(0)
    await expect(scans).toContainText('The chart starts at 10 scans')
    await expect(scans).toContainText('Workspace started')

    const waiting = page.locator('.ov-waiting')
    await expect(waiting).toContainText(/Waiting/)
    await expect(waiting.locator('.chart-rows')).toHaveCount(0)
    await expect(page.locator('.ov-ending')).toContainText('None')
  })

  test('new empty workspace keeps GettingStarted @smoke', async ({ page }) => {
    await seedOverview(page, { scenario: 'empty' })
    await expect(page.getByRole('region', { name: 'Getting started' })).toBeVisible()
    await expect(page.getByRole('heading', { name: /^Set up / })).toBeVisible()
    await expect(page.locator('.overview-page')).toHaveCount(0)
  })

  test('no GitHub shows Connect GitHub to see scans @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'no-github', storage: { [MOCK_KEYS.repositories]: '{}' } })

    await expect(page.locator('.ov-scans')).toContainText('Connect GitHub to see scans')
    await expect(page.locator('.ov-scans').getByRole('button', { name: 'Connect GitHub' })).toHaveAttribute('href', `/${WORKSPACE_ID}/repositories`)
    await expect(page.locator('.ov-repos')).toHaveCount(0)
    await expect(page.locator('.ov-policies')).toBeVisible()
  })

  test('retained scans with a failing overview refresh does not render an empty Repositories block @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'retained-scans', storage: { [MOCK_KEYS.repositories]: '{}' } })
    await expect(page.locator('.ov-repos')).toHaveCount(0)

    await page.locator('.ov-policies').getByRole('link', { name: 'All policies' }).click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/policies$`))
    await expect(page.getByRole('heading', { level: 1, name: 'Policies' })).toBeVisible()

    await page.evaluate(() => sessionStorage.setItem('mock-fail:overview-now', '1'))
    await page.getByRole('link', { name: 'Overview' }).first().click()
    await expect(page.locator('.ov-hd')).toContainText('Some parts could not load.')
    await expect(page.locator('.ov-repos')).toHaveCount(0)
  })

  test('GitHub connected without scans shows No scans yet @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'no-scans' })

    await expect(page.locator('.ov-scans')).toContainText('No scans yet')
    await expect(page.locator('.ov-scans').getByRole('button', { name: 'Add the scanner' })).toBeVisible()
    await expect(page.locator('.ov-repos')).toBeVisible()
    await expect(page.locator('.ov-repos')).not.toContainText('Findings in open pull requests')
  })

  test('no scans on these dates offers Show last 30 days @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'no-scans-in-range' })

    await expect(page.locator('.ov-scans')).toContainText('No scans on these dates')
    await expect(page.locator('.ov-scans').getByRole('button', { name: 'Show last 30 days' })).toBeVisible()
  })

  test('before workspace started shows clear message and Show last 30 days @regression', async ({ page }) => {
    await openOverview(page, {
      overviewScenario: 'before-start',
      query: 'range=custom&from=2025-01-01&to=2025-01-31',
    })

    await expect(page.locator('.ov-scans')).toContainText(/Before .* started/)
    await expect(page.locator('.ov-scans').getByRole('button', { name: 'Show last 30 days' })).toBeVisible()
  })

  test('audit log not kept before date shows Not kept before message @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'audit-not-kept' })

    await expect(page.locator('.ov-changes')).toContainText(/Not kept before /)
  })

  test('unconfirmed scan results count is shown under the Scans chart @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'untrusted' })

    await expect(page.locator('.ov-scans')).toContainText(/unconfirmed results? left out/)
  })

  test('when all scans are advisory, shows No confirmed scans and keeps the unconfirmed count @regression', async ({ page }) => {
    await openOverview(page, { overviewScenario: 'advisory-only' })

    const scans = page.locator('.ov-scans')
    await expect(scans).toContainText('No confirmed scans on these dates')
    await expect(scans).toContainText('3 unconfirmed results left out')
    await expect(scans.getByRole('button', { name: 'Show last 30 days' })).toBeVisible()
  })

  test('retained scans still render after GitHub is disconnected @regression', async ({ page }) => {
    await openOverview(page, {
      overviewScenario: 'retained-scans',
      storage: { [MOCK_KEYS.repositories]: '{}' },
    })

    const scans = page.locator('.ov-scans')
    await expect(scans.locator('h2')).toContainText(/\d+/)
    await expect(scans.locator('.chart-column').first()).toBeVisible()
    await expect(scans).not.toContainText('Connect GitHub to see scans')
  })

  test('no GitHub with failing scans shows scan error and retry instead of Connect GitHub @regression', async ({ page }) => {
    await openOverview(page, {
      overviewScenario: 'no-github',
      storage: { [MOCK_KEYS.repositories]: '{}' },
      session: { 'mock-fail:overview-dates': '1' },
    })

    const scans = page.locator('.ov-scans')
    await expect(scans).toContainText('Scans could not load.')
    await expect(scans.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(scans).not.toContainText('Connect GitHub to see scans')
  })

  test('no scanner set up with failing scans shows scan error and retry instead of No scans yet @regression', async ({ page }) => {
    await openOverview(page, {
      overviewScenario: 'no-scans',
      session: { 'mock-fail:overview-dates': '1' },
    })

    const scans = page.locator('.ov-scans')
    await expect(scans).toContainText('Scans could not load.')
    await expect(scans.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(scans).not.toContainText('No scans yet')
  })

  test('unavailable workspace settings shows error and retry instead of No policies yet when only policy is pending @regression', async ({ page }) => {
    const seed = buildMockSeed('rich')
    const pendingOnly = (JSON.parse(seed.storage[MOCK_KEYS.policies]) as Array<Record<string, unknown>>)
      .filter((item) => item.id === 'shared-policy-vendor')
    expect(pendingOnly).toHaveLength(1)

    await openOverview(page, {
      storage: { [MOCK_KEYS.policies]: JSON.stringify(pendingOnly) },
      session: { 'mock-fail:workspace-settings': '1' },
    })

    const policies = page.locator('.ov-policies')
    await expect(policies.locator('h2')).toContainText('1')
    await expect(policies).toContainText('Policy approval settings could not load.')
    await expect(policies).not.toContainText('No policies yet')

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:workspace-settings'))
    await policies.getByRole('button', { name: 'Try again' }).click()
    await expect(policies).toContainText('Waiting for approval')
  })

  test('loading state shows skeletons with Loading your overview status @regression', async ({ page }) => {
    await seedOverview(page, { session: { 'mock-delay:overview-now': '1200', 'mock-delay:overview-dates': '1200' } })
    await expect(page.locator('.overview-page').getByRole('status')).toContainText(/Loading your overview/i)
    await expect(page.locator('.overview-page [data-slot="skeleton"]').first()).toBeVisible()
  })

  test('one part failing keeps the other parts visible @regression', async ({ page }) => {
    await openOverview(page, { session: { 'mock-fail:overview-dates': '1' } })

    await expect(page.locator('.ov-needs')).toBeVisible()
    await expect(page.locator('.ov-repos')).toBeVisible()
    await expect(page.locator('.ov-waiting')).toBeVisible()
    await expect(page.locator('.ov-policies')).toBeVisible()
    await expect(page.locator('.ov-scans')).toContainText('Scans could not load.')
    await expect(page.locator('.ov-scans').getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('everything failing shows Your overview could not load @regression', async ({ page }) => {
    await seedOverview(page, {
      session: {
        'mock-fail:overview-now': '1',
        'mock-fail:overview-dates': '1',
        'mock-fail:policies': '1',
      },
    })

    await expect(page.getByRole('heading', { name: 'Your overview could not load' })).toBeVisible()
    await expect(page.getByText('Your work is safe. Try again in a moment.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('loading new dates keeps old numbers visible and marked @regression', async ({ page }) => {
    await openOverview(page)
    const scans = page.locator('.ov-scans')
    const initialHeading = await scans.locator('h2').innerText()
    expect(initialHeading).toMatch(/Scans\s*\d+/)

    await page.evaluate(() => sessionStorage.setItem('mock-delay:overview-dates', '1500'))
    await page.locator('.date-control-trigger').click()
    await page.getByRole('dialog', { name: 'Choose dates' }).getByRole('button', { name: 'Last 7 days' }).click()

    await expect(scans).toHaveAttribute('aria-busy', 'true')
    await expect(scans).toContainText('Updating')
    await expect(scans.locator('h2')).toHaveText(initialHeading)
    await expect(scans).toHaveAttribute('aria-busy', 'false')
  })
})
