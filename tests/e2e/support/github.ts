import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

/** The Connect GitHub dialog (a dialog on desktop, a bottom sheet on a phone). */
export const connectDialog = (page: Page) => page.getByRole('dialog', { name: /^(Connect GitHub|GitHub didn’t finish|GitHub is connected|Replace the GitHub app)$/ })

export const githubRegion = (page: Page) => page.getByRole('region', { name: 'GitHub', exact: true })

/** Seeds an already-created platform GitHub App in mock storage so Workspace Settings → Integrations can install it. */
export async function seedConfiguredGithubApp(page: Page, options: { login?: string; type?: 'organization' | 'personal'; appName?: string; appSlug?: string } = {}) {
  const login = options.login ?? 'acme-labs'
  const type = options.type ?? 'organization'
  const appName = options.appName ?? `Zentra (${login})`
  const appSlug = options.appSlug ?? `zentra-${login}`
  await page.addInitScript((app) => {
    localStorage.setItem('policy-desk.github-app.v1', JSON.stringify(app))
  }, {
    appName,
    appSlug,
    appUrl: `https://github.com/apps/${appSlug}`,
    target: { type, login },
    connectedAt: new Date().toISOString(),
    workspaceId: 'platform-app',
  })
}

/** Connects the workspace to an already-configured GitHub App from Workspace Settings → Integrations. */
export async function connectWorkspaceGithub(page: Page) {
  await githubRegion(page).getByRole('button', { name: /^(Continue on GitHub|Connect GitHub)$/ }).click()
  await expect(githubRegion(page).getByText('Connected', { exact: true })).toBeVisible()
}

/** What the mock's anonymous check of the App answers: whether accounts other than its own can install it. */
export async function setAppVisibility(page: Page, visibility: 'public' | 'private' | 'unknown') {
  await page.addInitScript((value) => {
    // Once per tab: a test changes it afterwards to stand for someone making the App public on GitHub.
    if (sessionStorage.getItem('e2e-visibility-seeded')) return
    sessionStorage.setItem('e2e-visibility-seeded', '1')
    localStorage.setItem('zentra.mock.github.visibility', value)
  }, visibility)
}

/** How many accounts GitHub offers this person when they come back to choose one (two by default). */
export async function setOfferedAccounts(page: Page, accounts: '0' | '1' | '2' | 'many') {
  await page.addInitScript((value) => localStorage.setItem('zentra.mock.github.accounts', value), accounts)
}

/** An organization the person could choose once its installation grants the App's Members permission. */
export async function setAwaitingPermission(page: Page, login: string) {
  await page.addInitScript((value) => localStorage.setItem('zentra.mock.github.awaitingPermission', value), login)
}
