import { expect, type Page } from '@playwright/test'
import type { Team } from './fixtures'

/** Page objects for the parts of the app these tests drive, using roles and accessible names. */
export const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
export const reviewSwitch = (page: Page) => page.getByRole('switch', { name: 'Policy review' })
export const turnOffDialog = (page: Page) => page.getByRole('alertdialog', { name: 'Turn off policy review?' })
export const openPolicy = (page: Page, team: Team, policyId: string) => page.goto(`/${team.workspaceId}/policies/${policyId}`)

/** The "All policies" library, once its heading and cards have rendered. */
export async function openPolicies(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/policies`)
  await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
}

export const policyCard = (page: Page, name: string) => page.getByRole('link').filter({ hasText: name })

/** The workspace settings page (sidebar "Settings"), on its "Policy review" section. */
export async function openSettings(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/workspace-management`)
  await page.getByRole('button', { name: 'Policy review' }).click()
}

export async function openNewPolicy(page: Page, team: Team, name: string) {
  // ?new=1 is what the sidebar's "Create a policy" button opens, and it works at any width.
  await page.goto(`/${team.workspaceId}/policies?new=1`)
  const dialog = page.getByRole('dialog', { name: 'Create a policy' })
  await dialog.getByLabel('Policy name').fill(name)
  return dialog
}

export async function editSummary(page: Page, summary: string) {
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Update policy' })
  await dialog.getByLabel(/Summary/).fill(summary)
  return dialog
}

export const horizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
