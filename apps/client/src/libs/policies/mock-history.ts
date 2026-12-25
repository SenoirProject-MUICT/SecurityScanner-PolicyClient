import type { PolicyApprovalEvent } from './types'

/** The mock data layer's approval history, shared with the mock label rename. */
const storageKey = 'policy-desk.approval-history.v1'

export function readMockHistory(): PolicyApprovalEvent[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(parsed) ? parsed as PolicyApprovalEvent[] : []
  } catch { return [] }
}

/** The note on a "labels changed" line, worded as the database words it. */
export function labelChangeNote(before: string[], after: string[]) {
  return `Before: ${before.join(', ') || 'none'}. After: ${after.join(', ') || 'none'}.`
}

export function addMockHistory(event: Omit<PolicyApprovalEvent, 'id' | 'occurredAt'>) {
  const stored: PolicyApprovalEvent = { ...event, id: crypto.randomUUID(), occurredAt: new Date().toISOString() }
  try { window.localStorage.setItem(storageKey, JSON.stringify([stored, ...readMockHistory()])) }
  catch { throw new Error('Your browser could not save approval history.') }
}
