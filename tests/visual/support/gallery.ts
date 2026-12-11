import type { Page } from '@playwright/test'
import { expect, settle, type Theme } from './fixtures'

export async function openStory(page: Page, story: string, theme: Theme) {
  await page.goto(`/visual.html?story=${story}&theme=${theme}`)
  await expect(page.getByTestId('gallery')).toBeVisible()
  await settle(page)
}
