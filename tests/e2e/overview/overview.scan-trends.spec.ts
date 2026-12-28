import { expect, test } from '../support/fixtures'
import { openOverview, WORKSPACE_ID } from '../support/overview'
import { buildMockSeed, MOCK_KEYS } from '../support/seed-mock'
import { expectTouchHeight } from '../support/touch'

test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

const dayKey = (offset: number) => {
  const now = new Date()
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

test.describe('Overview Scan trends link', () => {
  test('sits on one line with Table and Against and carries the chosen dates @smoke @regression', async ({ page }) => {
    await openOverview(page)

    const scans = page.locator('.ov-scans')
    const link = scans.getByRole('link', { name: 'Scan trends', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', `/${WORKSPACE_ID}/scan-trends?range=30d`)

    const footer = scans.locator('.ov-lks').filter({ hasText: 'Against' })
    await expect(footer.getByRole('link', { name: 'Scan trends', exact: true })).toBeVisible()
    const table = footer.getByRole('button', { name: 'Table', exact: true })
    await expect(table).toBeVisible()
    const against = footer.locator('.ov-meta-note').filter({ hasText: 'Against' })

    const boxes = [await link.boundingBox(), await table.boundingBox(), await against.boundingBox()]
    expect(boxes.every(Boolean)).toBe(true)
    const centers = boxes.map((box) => box!.y + box!.height / 2)
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(6)
    expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x)
    expect(boxes[1]!.x).toBeLessThan(boxes[2]!.x)

    // Choosing Last 7 days on Overview carries that choice into the link.
    await page.locator('.date-control-trigger').click()
    await page.getByRole('dialog', { name: 'Choose dates' }).getByRole('button', { name: 'Last 7 days' }).click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}\\?range=7d$`))
    await expect(link).toHaveAttribute('href', `/${WORKSPACE_ID}/scan-trends?range=7d`)

    await link.click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/scan-trends\\?range=7d$`))
    await expect(page.getByRole('heading', { name: 'Scan trends', level: 1 })).toBeVisible()
    await expect(page.locator('.date-control-trigger')).toContainText('Last 7 days')

    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}\\?range=7d$`))
    await expect(page.locator('.date-control-trigger')).toContainText('Last 7 days')
    await expect(page.locator('.ov-scans').getByRole('link', { name: 'Scan trends', exact: true }))
      .toHaveAttribute('href', `/${WORKSPACE_ID}/scan-trends?range=7d`)
  })

  test('carries custom dates to Scan trends and keeps them on Back @regression', async ({ page }) => {
    const from = dayKey(-7)
    const to = dayKey(-2)
    await openOverview(page, { query: `range=custom&from=${from}&to=${to}` })

    const norm = (text: string) => text.replace(/\s+/g, ' ').trim()
    const overviewDates = norm(await page.locator('.date-control-trigger').innerText())
    const link = page.locator('.ov-scans').getByRole('link', { name: 'Scan trends', exact: true })
    const href = await link.getAttribute('href')
    expect(href).toBeTruthy()
    const url = new URL(href!, 'http://localhost')
    expect(url.pathname).toBe(`/${WORKSPACE_ID}/scan-trends`)
    expect(url.searchParams.get('range')).toBe('custom')
    expect(url.searchParams.get('from')).toBe(from)
    expect(url.searchParams.get('to')).toBe(to)

    await link.click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/scan-trends\\?range=custom&from=${from}&to=${to}$`))
    await expect(page.getByRole('heading', { name: 'Scan trends', level: 1 })).toBeVisible()
    expect(norm(await page.locator('.date-control-trigger').innerText())).toBe(overviewDates)

    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}\\?range=custom&from=${from}&to=${to}$`))
    expect(norm(await page.locator('.date-control-trigger').innerText())).toBe(overviewDates)
    await expect(page.locator('.ov-scans').getByRole('link', { name: 'Scan trends', exact: true }))
      .toHaveAttribute('href', `/${WORKSPACE_ID}/scan-trends?range=custom&from=${from}&to=${to}`)
  })

  const emptyStates = [
    { name: 'connect GitHub', options: { overviewScenario: 'no-github' as const, storage: { [MOCK_KEYS.repositories]: '{}' } }, text: 'Connect GitHub to see scans' },
    { name: 'no scans yet', options: { overviewScenario: 'no-scans' as const }, text: 'No scans yet' },
    { name: 'no scans on these dates', options: { overviewScenario: 'no-scans-in-range' as const }, text: 'No scans on these dates' },
    { name: 'before workspace started', options: { overviewScenario: 'before-start' as const, query: 'range=custom&from=2025-01-01&to=2025-01-31' }, text: /Before .* started/ },
  ]

  for (const state of emptyStates) {
    test(`is missing when ${state.name} @regression`, async ({ page }) => {
      await openOverview(page, state.options)
      const scans = page.locator('.ov-scans')
      await expect(scans).toContainText(state.text)
      await expect(scans.getByRole('link', { name: 'Scan trends' })).toHaveCount(0)
    })
  }

  test('stays when there are only a few scans, without a Table toggle @regression', async ({ page }) => {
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
    await expect(scans.getByRole('link', { name: 'Scan trends', exact: true })).toBeVisible()
    await expect(scans.getByRole('button', { name: 'Table' })).toHaveCount(0)
  })

  test('is shown to a reviewer and opens Scan trends @regression', async ({ page }) => {
    await openOverview(page, { role: 'reviewer' })

    const link = page.locator('.ov-scans').getByRole('link', { name: 'Scan trends', exact: true })
    await expect(link).toBeVisible()
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}/scan-trends\\?range=30d$`))
    await expect(page.getByRole('heading', { name: 'Scan trends', level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { name: /^Results/ })).toBeVisible()
  })

  test('keeps the footer inside a 390 px phone with no horizontal scroll @mobile @a11y @regression', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openOverview(page)

    const scans = page.locator('.ov-scans')
    const link = scans.getByRole('link', { name: 'Scan trends', exact: true })
    const table = scans.getByRole('button', { name: 'Table', exact: true })
    await expect(link).toBeVisible()
    await expect(table).toBeVisible()

    for (const locator of [link, table]) {
      const box = await locator.boundingBox()
      expect(box).toBeTruthy()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(390)
      expectTouchHeight(box!.height)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

    await table.click()
    await expect(scans.getByRole('table', { name: /Scans/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
