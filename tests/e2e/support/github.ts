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

/**
 * Gives a connected mock workspace a second account, as one that connected two before the one-account rule
 * still has. It copies the first account under new ids, with `legacy-` repository names except `payments-api`,
 * which both accounts have. Reload afterwards.
 */
export async function seedSecondAccount(page: Page, workspaceId: string, options: { login: string; status?: string; syncError?: string; age?: number }) {
  await page.evaluate(({ workspaceId, login, status, syncError, age }) => {
    const key = 'policy-desk.repositories.v2'
    type Repository = { name: string; fullName: string; lastSyncedAt: string | null }
    type Record_ = { connection: { id: string; accountLogin: string; status: string; lastSyncedAt: string | null; manageUrl: string; repositories: Repository[] }; requests: { repositoryFullName: string }[]; syncCount: number; others?: Record_[] }
    const store = JSON.parse(localStorage.getItem(key)!) as Record<string, Record_>
    const record = store[workspaceId]!
    const copy = JSON.parse(JSON.stringify(record).replaceAll(record.connection.id, crypto.randomUUID())) as Record_
    delete copy.others
    Object.assign(copy.connection, { accountLogin: login, manageUrl: `https://github.com/organizations/${login}/settings/installations/1`, ...(status ? { status } : {}), ...(syncError ? { syncError } : {}) })
    for (const repository of copy.connection.repositories) {
      if (repository.name !== 'payments-api') repository.name = `legacy-${repository.name}`
      repository.fullName = `${login}/${repository.name}`
    }
    for (const request of copy.requests) {
      const name = request.repositoryFullName.split('/')[1]
      request.repositoryFullName = `${login}/${name === 'payments-api' ? name : `legacy-${name}`}`
    }
    if (age !== undefined) {
      const then = new Date(Date.now() - age).toISOString()
      for (const { connection } of [record, copy]) {
        connection.lastSyncedAt = then
        for (const repository of connection.repositories) if (repository.lastSyncedAt) repository.lastSyncedAt = then
      }
    }
    localStorage.setItem(key, JSON.stringify({ ...store, [workspaceId]: { ...record, others: [copy] } }))
  }, { workspaceId, ...options })
}
