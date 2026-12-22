import type { Page } from '@playwright/test'
import { connectGithub } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories.')

const rows = (page: Page) => page.getByRole('region', { name: 'Repositories' }).getByRole('link')

test.describe('Repository list: the scanner status of each row', () => {
  test('says it is checking, and never "No scanner", until the answer is known @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:scanner-status', '600000'))
    await page.reload()

    const row = rows(page).filter({ hasText: 'payments-api' })
    await expect(row).toContainText('Checking scanner…')
    await expect(row).toHaveAccessibleName(/Checking scanner/)
    await expect(rows(page).filter({ hasText: /No scanner|Scanner active/ })).toHaveCount(0)
  })

  test('says it could not check when the request fails @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:scanner-status', '1'))
    await page.reload()

    const row = rows(page).filter({ hasText: 'payments-api' })
    await expect(row).toContainText('Couldn’t check scanner')
    await expect(row).toHaveAccessibleName(/Couldn’t check scanner/)
    await expect(rows(page).filter({ hasText: 'No scanner' })).toHaveCount(0)
  })

  test('replaces the checking line with the answer @regression', async ({ team }) => {
    const page = await connectGithub(team)

    await expect(rows(page).filter({ hasText: /No scanner|Scanner/ }).first()).toBeVisible()
    await expect(rows(page).filter({ hasText: 'Checking scanner' })).toHaveCount(0)
  })

  test('says it could not check when refreshing an earlier answer fails @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.clock.install()
    await page.reload()
    await expect(rows(page).filter({ hasText: /Scanner active|No scanner/ }).first()).toBeVisible()

    await page.evaluate(() => sessionStorage.setItem('mock-fail:scanner-status', '1'))
    // Past the time the answer counts as fresh, so coming back to the list asks again.
    await page.clock.fastForward(31_000)
    await page.getByRole('tab', { name: /^Open/ }).click()
    await page.getByRole('tab', { name: /^Repositories/ }).click()

    const row = rows(page).filter({ hasText: 'payments-api' })
    await expect(row).toContainText('Couldn’t check scanner')
    await expect(rows(page).filter({ hasText: /Scanner active|No scanner/ })).toHaveCount(0)
  })
})
