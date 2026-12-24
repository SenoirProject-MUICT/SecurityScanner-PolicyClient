import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { keyField, manyPolicies, mockApi, openTryIt, reply, send } from '../support/try-it'

const themed = async (page: Page, theme: 'light' | 'dark') => {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
}
const axe = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])

const states = [
  { name: 'before sending', replies: [], sends: false },
  { name: 'a long answer', replies: [{ body: manyPolicies(60) }], sends: true },
  { name: 'a refused key', replies: [{ status: 401, body: { detail: 'Invalid or missing API key.' } }], sends: true },
  { name: 'a wait', replies: [{ status: 429, body: { detail: 'Too many.' }, headers: { 'retry-after': '42' } }], sends: true },
]

test.describe('Try it: readable everywhere', () => {
  test.skip(({ mode }) => mode !== 'mock', 'The replies are mocked.')

  for (const theme of ['light', 'dark'] as const) {
    for (const { name, replies, sends } of states) {
      const show = async (page: Page) => {
        await themed(page, theme)
        await mockApi(page, ...replies)
        await openTryIt(page)
        if (!sends) return
        await send(page)
        await expect(reply(page).getByRole('status').first()).toContainText(/\d{3}/)
      }

      test(`${name} passes axe in ${theme} @a11y`, async ({ page }) => {
        await show(page)
        await axe(page)
      })

      test(`${name} passes axe and fits a 390 phone in ${theme} @mobile @a11y`, async ({ page }) => {
        await show(page)
        await axe(page)
        expect(await horizontalOverflow(page)).toBe(0)
      })
    }
  }

  test('the paged form fits a 390 phone @mobile', async ({ page }) => {
    await openTryIt(page, '?endpoint=list')
    await expect(keyField(page)).toBeVisible()
    expect(await horizontalOverflow(page)).toBe(0)
  })

  test('after sending, focus stays on Send and Tab goes into the reply @a11y', async ({ page }) => {
    await mockApi(page, { body: manyPolicies(60) })
    await openTryIt(page)
    await keyField(page).fill('pdk_live_sample0keyboard')
    await page.getByRole('button', { name: 'Send', exact: true }).press('Enter')
    await expect(reply(page)).toContainText('60 policies')

    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(reply(page).locator(':focus')).toHaveCount(1)
  })
})
