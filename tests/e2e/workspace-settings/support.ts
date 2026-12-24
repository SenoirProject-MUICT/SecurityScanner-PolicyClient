import type { Page } from '@playwright/test'

/** The Workspace settings menu, and one section's link in it. */
export const settingsNav = (page: Page) => page.getByRole('navigation', { name: 'Workspace settings' })
export const sectionLink = (page: Page, name: string) => settingsNav(page).getByRole('link', { name, exact: true })

export const settingsPath = (workspaceId: string, section?: string) => `/${workspaceId}/workspace-management${section ? `?section=${section}` : ''}`

/** The enabled sections and the h1 each one opens with. */
export const sections = [
  { id: 'general', link: 'General', title: 'General' },
  { id: 'members', link: 'Members', title: 'Members' },
  { id: 'policy-review', link: 'Policy review', title: 'Policy review' },
  { id: 'integrations', link: 'Integrations', title: 'Integrations' },
  { id: 'notifications', link: 'Notifications', title: 'Notifications' },
  { id: 'training-data', link: 'Training data', title: 'Training data' },
  { id: 'danger', link: 'Danger zone', title: 'Danger zone' },
] as const

/** A 1x1 PNG: valid magic bytes, tiny. */
export const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
