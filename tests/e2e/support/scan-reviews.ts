import type { Page } from '@playwright/test'
import { expect, type Persona, type Team } from './fixtures'

/** Opens Security reviews as a persona, after connecting the mock GitHub so sample reviews exist. */
export async function openSecurityReviews(team: Team, persona: Persona = 'owner', viewport?: { width: number; height: number }) {
  const page = await team.as(persona)
  if (viewport) await page.setViewportSize(viewport)
  if (persona === 'owner') {
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
  }
  await page.goto(`/${team.workspaceId}/security-reviews`)
  return page
}

export const reviewList = (page: Page) => page.getByRole('list', { name: 'Security reviews' })
