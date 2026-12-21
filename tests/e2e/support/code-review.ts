import type { Page } from '@playwright/test'
import { expect, type Team } from './fixtures'

/** Opens Repository as the workspace admin and connects the mock client's sample GitHub account. */
export async function connectGithub(team: Team, viewport?: { width: number; height: number }) {
  const page = await team.as('admin')
  if (viewport) await page.setViewportSize(viewport)
  await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
  return page
}

export async function openRepository(page: Page, name: string) {
  await page.getByRole('region', { name: 'Repositories' }).getByRole('link').filter({ hasText: name }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}
