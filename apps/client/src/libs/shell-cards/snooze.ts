/**
 * Hiding rules for the two sidebar cards. Pure functions over plain values, so the storage and
 * the clock stay with the caller. Everything lives in this browser; there is no server side.
 */
export const DAY_MS = 24 * 60 * 60 * 1000

/** A finished setup guide stays until "Done", or until it has been seen in this many sessions. */
export const FINISHED_SESSIONS_LIMIT = 3

export type SetupGuideState = { state: 'open' } | { state: 'snoozed'; until: number } | { state: 'off' }

/**
 * The record under policydesk-setup:v1:{user}:{workspace}. Before the cards it held the word
 * "open" or "hidden", so both still read. No record means setup was never started in this browser.
 */
export function parseSetupGuide(raw: string | null): SetupGuideState | null {
  if (raw === 'open') return { state: 'open' }
  if (raw === 'hidden') return { state: 'off' }
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as { state?: unknown; until?: unknown }
    if (value.state === 'open') return { state: 'open' }
    if (value.state === 'off') return { state: 'off' }
    if (value.state === 'snoozed' && typeof value.until === 'number' && Number.isFinite(value.until)) return { state: 'snoozed', until: value.until }
  } catch { /* Unreadable means never started. */ }
  return null
}

export function serializeSetupGuide(value: SetupGuideState) {
  return JSON.stringify(value)
}

export function snoozeSetupGuide(days: number, now: number): SetupGuideState {
  return { state: 'snoozed', until: now + days * DAY_MS }
}

export function isSetupGuideVisible(value: SetupGuideState | null, now: number) {
  if (!value) return false
  if (value.state === 'snoozed') return now >= value.until
  return value.state === 'open'
}

/** The profile menu's "Show setup guide" row: only while the guide is hidden. */
export function setupGuideRestorable(value: SetupGuideState | null, now: number) {
  if (!value) return false
  return value.state === 'off' || (value.state === 'snoozed' && now < value.until)
}

/** `until: null` means until a newer version is out. */
export type UpdateHide = { version: string; until: number | null }

export const remindAboutUpdateTomorrow = (version: string, now: number): UpdateHide => ({ version, until: now + DAY_MS })
export const skipUpdate = (version: string): UpdateHide => ({ version, until: null })

export function isUpdateCardHidden(hide: UpdateHide | null, version: string, now: number) {
  if (!hide || hide.version !== version) return false
  return hide.until === null || now < hide.until
}

export function parseUpdateHide(raw: string | null): UpdateHide | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as { version?: unknown; until?: unknown }
    if (typeof value.version !== 'string') return null
    if (value.until === null) return { version: value.version, until: null }
    if (typeof value.until === 'number' && Number.isFinite(value.until)) return { version: value.version, until: value.until }
  } catch { /* Unreadable means not hidden. */ }
  return null
}

export function serializeUpdateHide(value: UpdateHide) {
  return JSON.stringify(value)
}

/** How many sessions have seen the finished card. `gone` once it has had its three. */
export function nextFinishedSessions(count: number, countedThisSession: boolean) {
  const next = countedThisSession ? count : count + 1
  return { count: next, gone: next > FINISHED_SESSIONS_LIMIT }
}

/** "Wednesday" for a time within the next week, a date after that. */
export function untilLabel(until: number, now: number) {
  const date = new Date(until)
  return until - now < 7 * DAY_MS
    ? date.toLocaleDateString('en-GB', { weekday: 'long' })
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
