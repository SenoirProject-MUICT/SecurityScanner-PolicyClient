import type { Page } from '@playwright/test'

export const sidebarNav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
export const navLink = (page: Page, name: string) => sidebarNav(page).getByRole('link', { name, exact: true })
/** The workspace menu sits under the product mark; the account menu is at the bottom. */
export const workspaceMenuButton = (page: Page) => page.getByRole('button', { name: /^Workspace menu/ })
export const profileMenuButton = (page: Page) => page.getByRole('button', { name: /^Account menu/ })
export const brandLink = (page: Page) => page.getByRole('link', { name: 'Zentra, go to Overview' })
export const menuItem = (page: Page, name: string | RegExp) => page.getByRole('menuitem', { name })
export const sidebarToggle = (page: Page) => page.getByRole('button', { name: 'Toggle sidebar' })
/** The tooltip has no ARIA role, so it is found by its class. */
export const tooltip = (page: Page, text: string) => page.locator('.ui-tooltip').filter({ hasText: text })

export const destinations = [
  { name: 'Overview', path: /\/mock-workspace-[^/]+\/?$/ },
  { name: 'Policies', path: /\/policies$/ },
  { name: 'Labels', path: /\/labels$/ },
  { name: 'Draft with AI', path: /\/assistant$/ },
  { name: 'Code review', path: /\/repositories$/ },
  { name: 'Members', path: /\/workspace-management\?section=members$/ },
  { name: 'Settings', path: /\/workspace-management$/ },
]
