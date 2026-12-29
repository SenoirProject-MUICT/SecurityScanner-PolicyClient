import { formatDayMonthYear } from '../format/index.ts'
import i18n from '../i18n/index.ts'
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
  return formatDayMonthYear(date)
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

/** Read-confirmation copy bound to a language, so a language switch recomputes it (React Compiler caches by argument). */
export function readConfirmationCopy(language?: string) {
  const t = i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
  return {
    get askTitle() { return t('read.askTitle') },
    askBody: (version: number) => t('read.askBody', { version }),
    get askButton() { return t('read.askButton') },
    get newVersionTitle() { return t('read.newVersionTitle') },
    newVersionBody: (previousVersion: number, previousDate: string | null, currentVersion: number) =>
      previousDate
        ? t('read.newVersionBodyWithDate', { previous: previousVersion, date: previousDate, current: currentVersion })
        : t('read.newVersionBody', { previous: previousVersion, current: currentVersion }),
    get staleTitle() { return t('read.staleTitle') },
    get staleBody() { return t('read.staleBody') },
    confirmVersionButton: (version: number) => t('read.confirmVersionButton', { version }),
    get seeWhatChanged() { return t('read.seeWhatChanged') },
    get saving() { return t('read.saving') },
    get saveError() { return t('read.saveError') },
    get staleLoadError() { return t('read.staleLoadError') },
    get tryAgain() { return t('read.tryAgain') },
    get reloadPolicy() { return t('read.reloadPolicy') },
    savedToast: (version: number) => t('read.savedToast', { version }),
    get notApproved() { return t('read.notApproved') },
    get turnedOff() { return t('read.turnedOff') },
    get notRequired() { return t('read.notRequired') },
  } as const
}

export const READ_CONFIRMATION_COPY = readConfirmationCopy()
