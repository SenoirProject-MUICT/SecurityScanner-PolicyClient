import { openPolicies, openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

test.describe('policy read confirmation on phone', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 390, height: 844 } })

  for (const theme of ['light', 'dark'] as const) {
    test(`button is full touch height, fits without horizontal overflow, and confirms in ${theme} @mobile @regression`, async ({ team }) => {
      await team.setReview(false)
      const id = await team.createPolicy('admin', 'Using AI tools at work', 'publish')
      const page = await team.as('reviewer')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await setMockPolicy(page, id, {
        description: 'You may use the AI tools on the approved list. Do not paste customer data, passwords or contracts into any of them.',
        version: 2,
        readConfirmationRequired: true,
        readConfirmationVersion: 2,
      })

      await openPolicy(page, team, id)
      const button = page.getByRole('button', { name: 'I have read this' })
      await expect(button).toBeVisible()
      const box = await button.boundingBox()
      expect(box && box.height).toBeGreaterThanOrEqual(44)

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      expect(overflow).toBe(false)

      await button.click()
      await expect(page.getByText(/You read version 2 on \d{1,2} [A-Z][a-z]{2} \d{4}\./)).toBeVisible()
    })
  }

  test('reviewer sees Your turn tab on phone and can open policy to read @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Mobile read policy', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      version: 1,
      readConfirmationRequired: true,
      readConfirmationVersion: 1,
    })

    await openPolicies(page, team)
    const turnTab = page.getByRole('button', { name: /Your turn/ })
    await expect(turnTab).toContainText('1')
    await turnTab.click()
    await page.getByRole('link', { name: 'Mobile read policy' }).click()
    await expect(page.getByRole('button', { name: 'I have read this' })).toBeVisible()
  })
})
