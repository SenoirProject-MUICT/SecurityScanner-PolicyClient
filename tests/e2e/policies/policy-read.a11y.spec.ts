import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

test.describe('policy read confirmation accessibility', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const theme of ['light', 'dark'] as const) {
    test(`keeps heading order, visible focus ring, time element, and error alert in ${theme} @a11y`, async ({ team }) => {
      await team.setReview(false)
      const id = await team.createPolicy('admin', 'Accessible read policy', 'publish')
      const page = await team.as('reviewer')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await setMockPolicy(page, id, {
        description: 'Plain text rule for everyone.',
        version: 2,
        readConfirmationRequired: true,
        readConfirmationVersion: 2,
      })
      await openPolicy(page, team, id)

      await expect(page.getByRole('heading', { level: 1, name: 'Accessible read policy' })).toHaveCount(1)
      await expect(page.getByRole('heading', { level: 2, name: 'Have you read this policy?' })).toBeVisible()

      const button = page.getByRole('button', { name: 'I have read this' })
      await button.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(button).toBeFocused()
      const hasFocusRing = await button.evaluate((el) => {
        const style = getComputedStyle(el)
        return style.outlineStyle !== 'none' || style.boxShadow !== 'none'
      })
      expect(hasFocusRing).toBe(true)

      // Error state uses role="alert".
      await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-read-confirm', 'offline'))
      await page.keyboard.press('Enter')
      await expect(page.getByRole('alert')).toContainText('Couldn’t save this. Check your connection, then try again.')

      // Confirm via keyboard and verify focus lands on the confirmed line with a <time datetime>.
      await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-read-confirm'))
      await page.getByRole('button', { name: 'Try again' }).click()
      const done = page.locator('.rd-done')
      await expect(done).toBeVisible()
      await expect(done).toBeFocused()
      await expect(done.locator('time[datetime]')).toHaveCount(1)
    })
  }
})
