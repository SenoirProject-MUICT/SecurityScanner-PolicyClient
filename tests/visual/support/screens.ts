import type { Page } from '@playwright/test'
import { expectPage, openApp, pendingPolicy } from './app'
import { expect, settle, type Theme } from './fixtures'

async function openConnectedCodeReview(page: Page, theme: Theme) {
  await openApp(page, 'repositories', { theme })
  await page.getByRole('button', { name: 'Connect GitHub' }).first().click()
  await expect(page.getByText('payments-api').first()).toBeVisible()
  // The "connected" toast is covered by the toast tests and would otherwise sit over the page.
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none !important }' })
  await settle(page)
}

async function openRepository(page: Page, theme: Theme) {
  await openConnectedCodeReview(page, theme)
  await page.locator('a[href*="/repositories/"]').filter({ hasText: 'policydesk-web' }).click()
  await expect(page.getByRole('heading', { name: 'Review queue' })).toBeVisible()
  await settle(page)
}

/** Every key page. Each is captured at desktop and phone width, in light and dark. */
export const screens: Record<string, (page: Page, theme: Theme, name: string) => Promise<void>> = {
  'sign-in': async (page, theme, name) => {
    await openApp(page, '/login', { theme, signedIn: false })
    await expectPage(page, name, 'Welcome back')
  },
  'workspace-setup': async (page, theme, name) => {
    await openApp(page, '/', { theme, workspaces: 0 })
    await expectPage(page, name, 'Set up your workspace')
  },
  'workspace-picker': async (page, theme, name) => {
    await openApp(page, '/', { theme, workspaces: 2 })
    await expectPage(page, name, 'Choose a workspace', 'Design Guild')
  },
  'getting-started': async (page, theme, name) => {
    await openApp(page, '', { theme, policies: [] })
    await expectPage(page, name, 'Add your first policy')
  },
  overview: async (page, theme, name) => {
    await openApp(page, '', { theme })
    await expectPage(page, name, 'Recently updated', 'Secure code review')
  },
  policies: async (page, theme, name) => {
    await openApp(page, 'policies', { theme })
    await expectPage(page, name, 'Secure code review', 'Incident response basics')
  },
  'policy-detail': async (page, theme, name) => {
    await openApp(page, 'policies/sample-secure-review', { theme })
    await expectPage(page, name, 'Secure code review', 'POLICY DETAILS')
  },
  'policy-approval': async (page, theme, name) => {
    await openApp(page, 'policies/visual-pending', { theme, review: true, policies: [pendingPolicy()] })
    await expectPage(page, name, 'Access control', 'Reject')
  },
  labels: async (page, theme, name) => {
    await openApp(page, 'labels', { theme })
    await expectPage(page, name, 'Engineering')
  },
  'code-review-connect': async (page, theme, name) => {
    await openApp(page, 'repositories', { theme })
    await expectPage(page, name, 'Connect GitHub')
  },
  'code-review': async (page, theme, name) => {
    await openConnectedCodeReview(page, theme)
    await expectPage(page, name, 'policydesk-web', 'payments-api')
  },
  repository: async (page, theme, name) => {
    await openRepository(page, theme)
    await expectPage(page, name, 'Review queue')
  },
  'pull-request': async (page, theme, name) => {
    await openRepository(page, theme)
    await page.locator('li > a[href*="/repositories/"]').first().click()
    await expect(page).toHaveURL(/repositories\/[^/]+\/[^/]+$/)
    await expect(page.getByRole('region', { name: 'Description' })).toBeVisible()
    await expectPage(page, name)
  },
  team: async (page, theme, name) => {
    await openApp(page, 'team', { theme })
    await expectPage(page, name, 'Team members', 'alex@zentra.demo', 'Join codes')
  },
  'workspace-settings': async (page, theme, name) => {
    await openApp(page, 'workspace-management', { theme })
    await expectPage(page, name, 'Workspace details shared with your team.')
  },
  'account-settings': async (page, theme, name) => {
    await openApp(page, 'settings', { theme })
    await expectPage(page, name, 'Settings')
  },
  assistant: async (page, theme, name) => {
    await openApp(page, 'assistant', { theme })
    await expectPage(page, name, 'Draft')
  },
}
