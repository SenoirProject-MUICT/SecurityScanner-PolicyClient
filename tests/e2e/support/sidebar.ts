import type { Page } from '@playwright/test'

export const sidebarNav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
export const navLink = (page: Page, name: string) => sidebarNav(page).getByRole('link', { name, exact: true })
/** The workspace menu sits under the product mark; the account menu is at the bottom. */
export const workspaceMenuButton = (page: Page) => page.getByRole('button', { name: /^Workspace menu/ })
export const profileMenuButton = (page: Page) => page.getByRole('button', { name: /^Account menu/ })
/** The gear beside the profile; it opens the Quick settings popover (Appearance, Settings). */
export const quickSettingsButton = (page: Page) => page.getByRole('button', { name: 'Quick settings' })
export const quickSettingsMenu = (page: Page) => page.getByRole('menu', { name: 'Quick settings' })
export const brandLink = (page: Page) => page.getByRole('link', { name: 'Zentra, go to Overview' })
export const menuItem = (page: Page, name: string | RegExp) => page.getByRole('menuitem', { name, exact: typeof name === 'string' })
export const sidebarToggle = (page: Page) => page.getByRole('button', { name: 'Toggle sidebar' })
/** The tooltip has no ARIA role, so it is found by its class. */
export const tooltip = (page: Page, text: string) => page.locator('.ui-tooltip').filter({ hasText: text })

export const destinations = [
  { name: 'Overview', path: /\/mock-workspace-[^/]+\/?$/ },
  { name: 'Policies', path: /\/policies$/ },
  { name: 'Labels', path: /\/labels$/ },
  { name: 'Draft with AI', path: /\/assistant$/ },
  { name: 'Repository', path: /\/repositories$/ },
  { name: 'Security reviews', path: /\/security-reviews$/ },
  { name: 'Scan trends', path: /\/scan-trends$/ },
  { name: 'Training data', path: /\/training-data$/ },
  { name: 'Audit log', path: /\/audit-log$/ },
]
