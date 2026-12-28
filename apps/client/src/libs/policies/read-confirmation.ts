import type { Policy } from './types.ts'

export type ReadConfirmationConflict = 'version_changed' | 'not_active' | 'not_required'

export type ReadConfirmationViewState =
  | { kind: 'hidden' }
  | { kind: 'confirmed'; version: number; confirmedAt: string }
  | { kind: 'not_required' }
  | { kind: 'turned_off' }
  | { kind: 'not_approved' }
  | { kind: 'stale_conflict'; version: number; previousVersion: number | null; previousConfirmedAt: string | null }
  | { kind: 'new_version'; version: number; previousVersion: number; previousConfirmedAt: string | null }
  | { kind: 'ask'; version: number }

export function readConfirmationVersion(policy: Pick<Policy, 'version' | 'readConfirmationVersion'>): number {
  const version = policy.readConfirmationVersion
  return typeof version === 'number' && Number.isInteger(version) && version >= 1 ? version : policy.version
}

export function needsPolicyReadConfirmation(
  policy: Pick<
    Policy,
    | 'status'
    | 'version'
    | 'readConfirmationRequired'
    | 'readConfirmationVersion'
    | 'readConfirmedVersion'
    | 'needsReadConfirmation'
  >,
): boolean {
  if (typeof policy.needsReadConfirmation === 'boolean') return policy.needsReadConfirmation
  if (!policy.readConfirmationRequired || policy.status !== 'active') return false
  return policy.readConfirmedVersion !== readConfirmationVersion(policy)
}

export function formatReadDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'recently'
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

export function getReadConfirmationState(
  policy: Pick<
    Policy,
    | 'status'
    | 'version'
    | 'readConfirmationRequired'
    | 'readConfirmationVersion'
    | 'readConfirmedVersion'
    | 'readConfirmedAt'
  >,
  runtime: { staleVersion?: number | null; conflict?: ReadConfirmationConflict | null } = {},
): ReadConfirmationViewState {
  if (runtime.conflict === 'not_required') return { kind: 'not_required' }
  if (runtime.conflict === 'not_active') {
    if (policy.status === 'draft' || policy.status === 'pending' || policy.status === 'rejected') {
      return { kind: 'not_approved' }
    }
    return { kind: 'turned_off' }
  }
  if (!policy.readConfirmationRequired) return { kind: 'hidden' }

  const version = readConfirmationVersion(policy)
  const confirmedVersion = policy.readConfirmedVersion ?? null
  const confirmedAt = policy.readConfirmedAt ?? null

  if (confirmedVersion !== null && confirmedVersion === version && confirmedAt) {
    return { kind: 'confirmed', version, confirmedAt }
  }
  if (policy.status === 'inactive') return { kind: 'turned_off' }
  if (policy.status !== 'active') return { kind: 'not_approved' }
  if (runtime.staleVersion != null && runtime.staleVersion >= version) {
    const hasPrevious = confirmedVersion !== null && confirmedVersion < runtime.staleVersion
    return {
      kind: 'stale_conflict',
      version: runtime.staleVersion,
      previousVersion: hasPrevious ? confirmedVersion : null,
      previousConfirmedAt: hasPrevious ? confirmedAt : null,
    }
  }
  if (confirmedVersion !== null && confirmedVersion < version) {
    return {
      kind: 'new_version',
      version,
      previousVersion: confirmedVersion,
      previousConfirmedAt: confirmedAt,
    }
  }
  return { kind: 'ask', version }
}

export const READ_CONFIRMATION_COPY = {
  askTitle: 'Have you read this policy?',
  askBody: (version: number) =>
    `Choose the button when you have read version ${version}. Your name and the date are saved. The owner and security admins can see them.`,
  askButton: 'I have read this',
  newVersionTitle: 'The text changed since you read it',
  newVersionBody: (previousVersion: number, previousDate: string | null, currentVersion: number) =>
    previousDate
      ? `You read version ${previousVersion} on ${previousDate}. Version ${currentVersion} is the one that applies now.`
      : `You read version ${previousVersion}. Version ${currentVersion} is the one that applies now.`,
  staleTitle: 'The text changed while you were reading',
  staleBody: 'The newest version is shown above. Read it, then confirm.',
  confirmVersionButton: (version: number) => `I have read version ${version}`,
  seeWhatChanged: 'See what changed',
  saving: 'Saving…',
  saveError: 'Couldn’t save this. Check your connection, then try again.',
  staleLoadError: 'The policy changed while you were reading, and we couldn’t load the newest version. Try again.',
  tryAgain: 'Try again',
  reloadPolicy: 'Reload policy',
  savedToast: (version: number) => `Saved. You read version ${version}.`,
  notApproved: 'People are asked when the policy is on.',
  turnedOff: 'This policy is off. You don’t need to confirm.',
  notRequired: 'This policy does not ask people to confirm reading it.',
} as const
