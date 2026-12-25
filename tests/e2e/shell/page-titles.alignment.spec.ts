import { expect, test } from '../support/fixtures'
import { MAIN_PAGES, measureTitle, seedMainPages } from '../support/page-titles'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample data.')

type Title = Awaited<ReturnType<typeof measureTitle>>
// Pages with a line of text under the title have a different distance to their first content.
const WITHOUT_DESCRIPTION = ['Training data', 'Labels']

function expectSameTitle(actual: Title, reference: Title, where: string) {
  for (const key of ['x', 'y'] as const) {
    expect.soft(Math.abs(actual[key] - reference[key]), `${where}: title ${key} is ${actual[key]}, Policies has ${reference[key]}`).toBeLessThanOrEqual(1)
  }
  const { size, weight, lineHeight, spacing, colour } = reference
  expect.soft(actual, `${where}: title style`).toMatchObject({ size, weight, lineHeight, spacing, colour })
}

async function compareMainPages(page: Page) {
  const workspaceId = await seedMainPages(page)
  let reference: Title | undefined
  for (const { path, title } of MAIN_PAGES) {
    await page.goto(`/${workspaceId}/${path}`)
    const measured = await measureTitle(page, title)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    reference ??= measured
    expectSameTitle(measured, reference, title)
    if (WITHOUT_DESCRIPTION.includes(title)) {
      expect.soft(Math.abs(measured.gap! - reference.gap!), `${title}: ${measured.gap}px under the title, Policies has ${reference.gap}px`).toBeLessThanOrEqual(1)
    }
  }
}

test.describe('Page titles on the main pages', () => {
  test('sit in the same place and look like the Policies title @regression', async ({ page }) => {
    await compareMainPages(page)
  })

  test('sit in the same place on a phone @mobile @regression', async ({ page }) => {
    await compareMainPages(page)
  })

  test('keep the header buttons clear of the line under the title @mobile @regression', async ({ page }) => {
    const workspaceId = await seedMainPages(page)
    await page.goto(`/${workspaceId}/repositories`)
    // The header's own buttons arrive with the data.
    const add = page.getByRole('button', { name: 'Add repositories', exact: true })
    const description = page.getByText(/open pull requests? across/)
    await expect(add).toBeVisible()
    await expect(description).toBeVisible()
    const button = (await add.boundingBox())!
    expect((await description.boundingBox())!.y).toBeGreaterThanOrEqual(button.y + button.height)
  })

  test('stay put while training data loads, fails and arrives @regression', async ({ page }) => {
    const workspaceId = await seedMainPages(page)
    await page.goto(`/${workspaceId}/policies`)
    const reference = await measureTitle(page, 'Policies')

    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    let failing = true
    await page.route(/\/training-samples/, async (route) => {
      await held
      if (failing) return route.fulfill({ status: 500, json: { detail: 'Unavailable' } })
      return route.fallback()
    })
    await page.goto(`/${workspaceId}/training-data`)
    await expect(page.getByRole('status', { name: 'Loading training samples' })).toBeVisible()
    expectSameTitle(await measureTitle(page, 'Training data'), reference, 'loading')

    answer()
    const retry = page.getByRole('button', { name: 'Try again' })
    await expect(retry).toBeVisible()
    expectSameTitle(await measureTitle(page, 'Training data'), reference, 'error')

    failing = false
    await retry.click()
    await expect(page.getByRole('status').filter({ hasText: /^Showing/ })).toBeVisible()
    expectSameTitle(await measureTitle(page, 'Training data'), reference, 'loaded')
  })
})
