import type { Page } from '@playwright/test'
import { expect, test, themes } from '../support/fixtures'
import { openStory } from '../support/gallery'

const hovered = [
  { story: 'button', target: (page: Page) => page.getByRole('button', { name: 'default', exact: true }).first() },
  { story: 'button', target: (page: Page) => page.getByRole('button', { name: 'outline', exact: true }).first() },
  { story: 'toggle', target: (page: Page) => page.getByRole('button', { name: 'Outline', exact: true }) },
]
const focused = ['button', 'input', 'textarea', 'switch', 'select', 'toggle', 'breadcrumb']

test.describe('interaction states @visual', () => {
  for (const theme of themes) {
    for (const { story, target } of hovered) {
      test(`hover ${story} ${hovered.findIndex((item) => item.target === target) + 1}, ${theme}`, async ({ page }, info) => {
        await openStory(page, story, theme)
        await target(page).hover()
        await expect(target(page)).toHaveScreenshot(`${info.title.replace(/[ ,]+/g, '-')}.png`)
      })
    }

    for (const story of focused) {
      test(`keyboard focus ${story}, ${theme}`, async ({ page }) => {
        await openStory(page, story, theme)
        await page.keyboard.press('Tab')
        await expect(page.getByTestId('gallery')).toHaveScreenshot(`focus-${story}-${theme}.png`)
      })
    }
  }
})
