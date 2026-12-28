import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const longText = Array.from({ length: 80 }, (_, index) => `Rule ${index + 1}: customer data stays in the approved region.`).join(' ')

test.describe('policy ID from More actions', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Seeds the policy text in the mock client')

  for (const phone of [false, true]) {
    test(`Show policy ID opens the ID window when copying is unavailable${phone ? ' @mobile' : ''} @regression`, async ({ team, page }) => {
      await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 })
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      })
      const id = await team.createPolicy('admin', 'Long policy', 'draft')
      await setMockPolicy(page, id, { description: longText })
      await team.as('admin')
      await page.goto(`/${team.workspaceId}/policies/${id}?q=rule`)
      await expect(page.getByRole('heading', { level: 1, name: 'Long policy' })).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 0))
      expect(await page.evaluate(() => window.scrollY)).toBe(0)

      const idText = page.locator('.policy-facts-id code')
      await expect(idText).toHaveCount(1)
      if (phone) expect((await idText.boundingBox())!.y).toBeGreaterThan(844)

      const more = page.getByRole('button', { name: 'More actions' })
      await more.click()
      if (phone) await page.getByRole('dialog').getByRole('button', { name: 'Show policy ID' }).click()
      else await page.getByRole('menuitem', { name: 'Show policy ID' }).click()

      const dialog = page.getByRole('dialog', { name: 'Policy ID' })
      const field = dialog.getByRole('textbox', { name: 'policy ID' })
      await expect(dialog).toBeVisible()
      await expect(field).toHaveValue(id)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(more).toBeFocused()
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })
  }
})
