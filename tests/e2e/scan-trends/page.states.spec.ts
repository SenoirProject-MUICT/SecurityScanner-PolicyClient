import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { seedOverview } from '../support/overview'
import { buildMockSeed, MOCK_KEYS, MOCK_USER } from '../support/seed-mock'

async function openTrends(page: Page, query = '', scenario = '') {
  if (scenario) await page.addInitScript((value) => sessionStorage.setItem('mock-scenario:scan-trends', value), scenario)
  await page.clock.setFixedTime(new Date('2026-12-28T12:00:00Z'))
  await seedOverview(page, { path: '/scan-trends' + query })
}

test.describe('scan trends states', () => {
  test.beforeEach(({ mode }) => test.skip(mode !== 'mock', 'Uses the seeded scan history'))

  test('filters repositories and keeps a chosen risk type in the address @regression', async ({ page }) => {
    await openTrends(page)
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter scans' })
    await sheet.getByRole('checkbox', { name: /payments-api/ }).check()
    await sheet.getByRole('button', { name: /^Show/ }).click()
    await expect(page).toHaveURL(/repository=/)
    await page.getByRole('button', { name: /Hidden instructions/ }).click()
    await expect(page).toHaveURL(/risk=hidden-instructions/)
    await page.reload()
    await expect(page.getByRole('button', { name: 'Remove Hidden instructions' })).toBeVisible()
    await page.getByRole('button', { name: 'Remove Hidden instructions' }).click()
    await expect(page).not.toHaveURL(/risk=/)
    await page.goBack()
    await expect(page.getByRole('button', { name: 'Remove Hidden instructions' })).toBeVisible()
  })

  for (const role of ['owner', 'security_admin', 'reviewer'] as const) {
    test(`shows the right charts for a ${role} @regression`, async ({ page }) => {
      const seed = buildMockSeed()
      const workspace = JSON.parse(seed.storage[MOCK_KEYS.workspaces])
      workspace.members.find((member: { userId: string }) => member.userId === MOCK_USER.id).role = role
      await seedOverview(page, { path: '/scan-trends', storage: { [MOCK_KEYS.workspaces]: JSON.stringify(workspace) } })
      await expect(page.getByRole('heading', { name: /^Results/, level: 2 })).toBeVisible()
      await expect(page.getByRole('heading', { name: /^Reviews/, level: 2 })).toHaveCount(role === 'reviewer' ? 0 : 1)
    })
  }

  test('uses timed rows for a quiet day and stacked charts for Last year @regression', async ({ page }) => {
    await openTrends(page, '?range=custom&from=2026-12-28&to=2026-12-28')
    const results = page.getByRole('region', { name: 'Results', exact: true })
    await expect(results.getByRole('list', { name: 'Finished scans' })).toBeVisible()
    await expect(results.getByText(/^Against /)).toHaveCount(0)
    await page.getByRole('button', { name: /28 Dec/ }).click()
    await page.getByRole('button', { name: /^Last year/ }).click()
    await expect(results.getByText(/Workspace started/)).toBeVisible()
    await results.getByRole('button', { name: 'Table' }).click()
    await expect(results.getByRole('columnheader', { name: 'Month' })).toBeVisible()
  })

  test('plots a busy day by hour without comparison arrows @regression', async ({ page }) => {
    await openTrends(page, '?range=custom&from=2026-12-27&to=2026-12-27')
    const results = page.getByRole('region', { name: 'Results', exact: true })
    await expect(results.getByRole('group', { name: /Finished scans, by hour/ }).getByRole('button')).toHaveCount(24)
    await results.getByRole('button', { name: 'Table' }).click()
    await expect(results.getByRole('columnheader', { name: 'Hour' })).toBeVisible()
    await expect(results.getByText(/^Against /)).toHaveCount(0)
  })

  test('shows the short list when there are only a few scans @regression', async ({ page }) => {
    await openTrends(page, '', 'few')
    await expect(page.getByRole('list', { name: 'Finished scans' }).getByRole('listitem')).toHaveCount(3)
    await expect(page.getByRole('region', { name: 'Risk types' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'By repository' })).toBeVisible()
  })

  test('explains a date window without any scans @regression', async ({ page }) => {
    await openTrends(page, '?range=custom&from=2026-12-25&to=2026-12-25')
    await expect(page.getByRole('heading', { name: 'No scans on these dates' })).toBeVisible()
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: /infra-config No scanner/ })).toBeDisabled()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Show last 30 days' }).click()
    await expect(page.getByRole('heading', { name: /^Results/, level: 2 })).toBeVisible()
  })

  test('explains an earlier date and returns to the default range @regression', async ({ page }) => {
    await openTrends(page, '?range=custom&from=2025-12-01&to=2025-12-05')
    await expect(page.getByRole('heading', { name: 'Before this workspace started' })).toBeVisible()
    await page.getByRole('button', { name: 'Show last 30 days' }).click()
    await expect(page.getByRole('heading', { name: /^Results/, level: 2 })).toBeVisible()
  })

  for (const [scenario, heading, action] of [
    ['empty', 'No scans yet', 'Add the scanner'],
    ['error', 'Scan trends could not load', 'Try again'],
    ['', 'No scans match', 'Show all repositories'],
  ]) {
    test(`shows the action for ${heading} @regression`, async ({ page }) => {
      await openTrends(page, scenario ? '' : '?repository=hr-assistant', scenario)
      await expect(page.getByRole('heading', { name: heading })).toBeVisible()
      const control = page.getByRole('button', { name: action })
      await expect(control).toBeVisible()
      if (action === 'Add the scanner') {
        await expect(control).toHaveAttribute('href', /\/repositories$/)
      }
      if (scenario === 'error') {
        await page.evaluate(() => sessionStorage.removeItem('mock-scenario:scan-trends'))
        await control.click()
        await expect(page.getByRole('heading', { name: /^Results/, level: 2 })).toBeVisible()
      }
    })
  }
})

test('keeps newer dates when a slower request finishes @regression', async ({ page, mode }) => {
  test.skip(mode !== 'mock', 'Controls latency using the mock data layer')
  await page.clock.install({ time: new Date('2026-12-28T12:00:00Z') })
  await page.addInitScript(() => sessionStorage.setItem('mock-delay:scan-trends', '20000'))
  await openTrends(page)
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: /payments-api/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('status', { name: 'Loading scan trends' })).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('mock-delay:scan-trends'))
  await page.getByRole('button', { name: /Last 30 days/ }).click()
  await page.getByRole('button', { name: /^Last 90 days/ }).click()
  const results = page.getByRole('region', { name: 'Results', exact: true })
  await results.getByRole('button', { name: 'Table' }).click()
  await expect(results.getByRole('columnheader', { name: 'Week from' })).toBeVisible()
  await page.clock.fastForward(21_000)
  await expect(results.getByRole('columnheader', { name: 'Week from' })).toBeVisible()
  await expect(page).toHaveURL(/range=90d/)
})

test('opens the trends endpoint through the workspace shell @smoke', async ({ team, mode }) => {
  test.skip(mode !== 'stack', 'Uses the real API in a fresh workspace')
  const page = await team.as('reviewer')
  const trendsResponse = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/scans/trends'))
  await page.goto(`/${team.workspaceId}/scan-trends`)
  const response = await trendsResponse
  expect(response.ok()).toBeTruthy()
  const payload = await response.json()
  expect(payload.reviews).toBeNull()
  expect(payload.range).toMatchObject({ unit: 'day', before_workspace_start: false })
  expect(payload).toMatchObject({
    repository_ids: [],
    results: { total: 0, untrusted_count: 0, recent: [] },
    severity: { total: 0 },
    risk_types: { items: [] },
    repositories: [],
  })
  await expect(page.getByRole('heading', { name: 'No scans yet' })).toBeVisible()
  await expect(page.getByText('Add the scanner', { exact: true })).toHaveCount(0)
})
