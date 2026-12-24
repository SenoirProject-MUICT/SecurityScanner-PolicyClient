import { useSyncExternalStore } from 'react'

/**
 * localStorage as a store, so the sidebar cards, the profile menu and the Overview agree within one
 * tab. The browser only announces changes made by other tabs, so our own writes announce themselves.
 */
const CHANGED = 'policydesk-shell-cards-changed'

export const setupGuideKey = (userId: string | undefined, workspaceId: string) => `policydesk-setup:v1:${userId}:${workspaceId}`
export const finishedGuideKey = (userId: string, workspaceId: string) => `policydesk-setup-done:v1:${userId}:${workspaceId}`
export const updateHideKey = (userId: string) => `policydesk-update-hide:v1:${userId}`

export function readStored(key: string) {
  try { return window.localStorage.getItem(key) } catch { return null }
}

export function writeStored(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch { /* Without storage the card simply comes back next visit. */ }
  window.dispatchEvent(new Event(CHANGED))
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange)
  window.addEventListener('storage', onChange)
  return () => { window.removeEventListener(CHANGED, onChange); window.removeEventListener('storage', onChange) }
}

export function useStoredString(key: string | undefined) {
  return useSyncExternalStore(subscribe, () => (key ? readStored(key) : null), () => null)
}
