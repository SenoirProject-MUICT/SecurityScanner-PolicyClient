import type { Page } from '@playwright/test'
import { expect } from './fixtures'

/** Opens a pull request from the mock GitHub data. */
export async function openPull(page: Page, workspaceId: string, title = 'Rotate staging database credentials') {
  await page.goto(`/${workspaceId}/repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await page.getByRole('link').filter({ hasText: 'infra-config' }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible()
}
