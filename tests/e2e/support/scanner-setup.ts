import { connectGithub, openRepository } from './code-review'
import type { Page } from '@playwright/test'
import type { Team } from './fixtures'
import { expect } from './fixtures'

/**
 * Opens the setup wizard of a sample repository by its address. Real people arrive from the Scanner tab
 * (see scanner-setup.entry.spec.ts); the address is the shorter way for specs about the wizard itself.
 * `flag` makes the mock client answer one setup problem in this tab (sessionStorage `mock-setup:<flag>`).
 */
export async function openSetupWizard(team: Team, repository: string, options: { flag?: string; size?: { width: number; height: number }; prepare?: (page: Page) => Promise<void> } = {}) {
  const page = await connectGithub(team, options.size)
  await openRepository(page, repository)
  if (options.flag) await page.evaluate((value) => sessionStorage.setItem(`mock-setup:${value}`, '1'), options.flag)
  await options.prepare?.(page)
  await page.goto(`${page.url().split('?')[0]}/scanner-setup`)
  await expect(page.getByRole('heading', { level: 1, name: `Set up the scanner for ${repository}` })).toBeVisible()
  return page
}
