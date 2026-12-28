import type { Page } from '@playwright/test'

/** The ten workspace events an Owner can configure, in the order the approved design shows them. */
export const ruleEvents = [
  { type: 'workspace.scan_blocked', label: 'A scan blocks a pull request', allowed: ['Owner', 'Security admin', 'Reviewer'], defaults: ['Owner', 'Security admin'] },
  { type: 'workspace.policy_waiting_approval', label: 'A policy waits for approval', allowed: ['Owner', 'Security admin'], defaults: ['Owner', 'Security admin'] },
  { type: 'workspace.policy_changed', label: 'A policy is changed', allowed: ['Owner', 'Security admin', 'Reviewer'], defaults: [] },
  { type: 'workspace.policy_ending_soon', label: 'A policy is about to end', allowed: ['Owner', 'Security admin'], defaults: ['Owner', 'Security admin'] },
  { type: 'workspace.github_sync_failed', label: 'GitHub sync fails', allowed: ['Owner', 'Security admin', 'Reviewer'], defaults: ['Owner', 'Security admin'] },
  { type: 'workspace.member_joined', label: 'A member joins', allowed: ['Owner', 'Security admin', 'Reviewer'], defaults: ['Owner'] },
  { type: 'workspace.member_left', label: 'A member leaves', allowed: ['Owner', 'Security admin', 'Reviewer'], defaults: ['Owner'] },
  { type: 'workspace.member_role_changed', label: 'A member’s role changes', allowed: ['Owner', 'Security admin', 'Reviewer'], defaults: ['Owner'] },
  { type: 'workspace.invitation_answered', label: 'An invitation is answered', allowed: ['Owner'], defaults: ['Owner'] },
  { type: 'workspace.github_connection_lost', label: 'GitHub connection is lost', allowed: ['Owner'], defaults: ['Owner'] },
] as const

/** Flags the mock client reads from this tab's sessionStorage: a slow, failing, forbidden or empty request. Call before the page loads. */
export async function mockFlag(page: Page, name: string, value = '1') {
  await page.addInitScript(([key, flag]) => sessionStorage.setItem(key, flag), [name, value] as const)
}

/** Same, for a running page (to let a retry succeed). */
export const clearMockFlag = (page: Page, name: string) => page.evaluate((key) => sessionStorage.removeItem(key), name)

export const PREFERENCES_KEY = 'policy-desk.mock-notification-preferences.v1'
export const RULES_KEY = 'policy-desk.mock-notification-rules.v1'
export const readLocal = <T>(page: Page, key: string) => page.evaluate((name) => JSON.parse(localStorage.getItem(name) ?? 'null') as T, key)

/** Base UI opens a tooltip for keyboard focus only, so arrive the way a keyboard user does: Tab past, then Shift+Tab back. */
export async function focusByKeyboard(page: Page, control: import('@playwright/test').Locator) {
  await control.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
}
