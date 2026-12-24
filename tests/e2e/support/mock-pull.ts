import type { Page } from '@playwright/test'
import { expect } from './fixtures'

/** Opens a pull request from the mock GitHub data. */
export async function openPull(page: Page, workspaceId: string, title = 'Rotate staging database credentials') {
  await page.goto(`/${workspaceId}/repositories?view=repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await page.getByRole('link').filter({ hasText: 'infra-config' }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Detail' })).toBeVisible()
}

/** Switches to one of the pull request detail tabs and waits for it to be active. */
export async function openPullTab(page: Page, name: 'Detail' | 'Pipeline' | 'Checks' | 'Changes') {
  const tab = page.getByRole('tab', { name: new RegExp(`^${name}\\b`) })
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/** Opens a pull request from the repository list without waiting for its live status, so loading states can be observed. */
export async function openPullFromList(page: Page, workspaceId: string, repository: string, title: string, { connected = false }: { connected?: boolean } = {}) {
  await page.goto(`/${workspaceId}/repositories?view=repositories`)
  if (!connected) await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await page.getByRole('link').filter({ hasText: repository }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
}

/** Replaces the description of an imported mock pull request, to test long text. */
export async function setMockDescription(page: Page, workspaceId: string, number: number, description: string) {
  await page.evaluate(({ workspaceId, number, description }) => {
    const key = 'policy-desk.repositories.v2'
    const store = JSON.parse(localStorage.getItem(key) ?? '{}')
    for (const request of store[workspaceId].requests) if (request.number === number) request.description = description
    localStorage.setItem(key, JSON.stringify(store))
  }, { workspaceId, number, description })
}

/** Connects the mock GitHub for a workspace and waits until its repositories are listed. */
export async function connectMock(page: Page, workspaceId: string) {
  await page.goto(`/${workspaceId}/repositories?view=repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await expect(page.getByRole('link').filter({ hasText: 'payments-api' })).toBeVisible()
}

/** Replaces the patch of one file of an imported mock pull request, to test patch sizes. */
export async function setMockPatch(page: Page, workspaceId: string, number: number, path: string, patch: string) {
  await page.evaluate(({ workspaceId, number, path, patch }) => {
    const key = 'policy-desk.repositories.v2'
    const store = JSON.parse(localStorage.getItem(key) ?? '{}')
    for (const request of store[workspaceId].requests) if (request.number === number) for (const file of request.files) if (file.path === path) file.patch = patch
    localStorage.setItem(key, JSON.stringify(store))
  }, { workspaceId, number, path, patch })
}

/** Sets this tab's mock switches (`mock-delay:`, `mock-fail:`, `mock-scenario:`); an empty value turns one off. */
export async function setMockStorage(page: Page, entries: Record<string, string>) {
  await page.evaluate((values) => {
    for (const [key, value] of Object.entries(values)) window.sessionStorage.setItem(key, value)
  }, entries)
}
