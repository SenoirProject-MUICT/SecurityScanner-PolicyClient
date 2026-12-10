import type { Page } from '@playwright/test'

export const sidebarNav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
export const navLink = (page: Page, name: string) => sidebarNav(page).getByRole('link', { name, exact: true })
export const accountButton = (page: Page) => page.getByLabel('Open profile menu')
export const sidebarToggle = (page: Page) => page.getByRole('button', { name: 'Toggle sidebar' })
export const workspaceSwitcher = (page: Page) => page.getByRole('combobox', { name: /Switch workspace/ })
/** The tooltip has no ARIA role, so it is found by its class. */
export const tooltip = (page: Page, text: string) => page.locator('.ui-tooltip').filter({ hasText: text })

export const destinations = [
  { name: 'Overview', path: /\/mock-workspace-[^/]+\/?$/ },
  { name: 'Policies', path: /\/policies$/ },
  { name: 'Labels', path: /\/labels$/ },
  { name: 'Draft with AI', path: /\/assistant$/ },
  { name: 'Code review', path: /\/repositories$/ },
  { name: 'Team', path: /\/team$/ },
  { name: 'Settings', path: /\/workspace-management$/ },
]
