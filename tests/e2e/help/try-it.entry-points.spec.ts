import { expect, test } from '../support/fixtures'
import { guideHeading } from '../support/help'
import { tryHeading } from '../support/try-it'

test.describe('Try it: how people get there', () => {
  test('the menu has it, after the two guides @smoke', async ({ page }) => {
    await page.goto('/help/api')
    await expect(guideHeading(page)).toBeVisible()
    const menu = page.getByRole('navigation', { name: 'API pages' })
    await expect(menu.getByRole('link')).toHaveText(['All policies', 'A page at a time', 'Try it'])
    await menu.getByRole('link', { name: 'Try it' }).click()

    await expect(tryHeading(page)).toBeVisible()
    await expect(page.getByText('Paste a key, press Send, and see exactly what your tool would get.')).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Try it' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('button', { name: 'All policies' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('each guide offers its own call @smoke', async ({ page }) => {
    for (const [guide, address, pressed] of [['/help/api', /\/help\/api\/try$/, 'All policies'], ['/help/api/list', /\/help\/api\/try\?endpoint=list$/, 'A page at a time']] as const) {
      await page.goto(guide)
      await page.getByRole('article').getByRole('link', { name: 'Try this call in your browser' }).click()
      await expect(tryHeading(page)).toBeVisible()
      await expect(page).toHaveURL(address)
      await expect(page.getByRole('button', { name: pressed, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
  })
})
