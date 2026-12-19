import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

/** The Connect GitHub dialog (a dialog on desktop, a bottom sheet on a phone). */
export const connectDialog = (page: Page) => page.getByRole('dialog', { name: /^(Connect GitHub|GitHub didn’t finish|GitHub is connected|Replace the GitHub app)$/ })

export const githubRegion = (page: Page) => page.getByRole('region', { name: 'This workspace', exact: true })

/** Opens the dialog from the workspace’s GitHub settings; the mock creates the App in place. */
export async function connectGithubApp(page: Page, options: { organization?: string } = {}) {
  await githubRegion(page).getByRole('button', { name: /^(Connect GitHub|Try again)$/ }).click()
  const dialog = connectDialog(page)
  if (options.organization) {
    await dialog.getByRole('radio', { name: /An organization/ }).check()
    await dialog.getByLabel('Organization name').fill(options.organization)
  }
  await dialog.getByRole('button', { name: 'Continue to GitHub' }).click()
  await expect(dialog.getByRole('heading', { name: 'GitHub is connected' })).toBeVisible()
}
