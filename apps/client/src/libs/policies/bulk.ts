export const POLICY_BULK_MAX = 200
export const POLICY_BULK_TYPED_CONFIRM_THRESHOLD = 10

export const POLICY_BULK_LIMIT_MESSAGE = 'You can change up to 200 policies at a time.'
export const POLICY_BULK_FORBIDDEN_MESSAGE = 'You can’t change policies any more. Ask the workspace owner.'

export type PolicyBulkAction = 'activate' | 'deactivate' | 'delete'

export type PolicyBulkResultCode =
  | 'changed'
  | 'unchanged'
  | 'not_found'
  | 'not_approved'
  | 'changed_since_read'
  | 'failed'

export type PolicyBulkItem = {
  id: string
  updatedAt?: string
}

export type PolicyBulkRequest = {
  action: PolicyBulkAction
  items: PolicyBulkItem[]
  localDate?: string
}

export type PolicyBulkResult = {
  id: string
  result: PolicyBulkResultCode
}

export type PolicyBulkFailure = {
  id: string
  result: Exclude<PolicyBulkResultCode, 'changed' | 'unchanged' | 'not_found'>
}

const APPROVED_STATUSES = new Set(['active', 'inactive'])

/** Client-side guard matching `PolicyBulkInput` in the backend schema. */
export function validateBulkInput(input: PolicyBulkRequest): void {
  if (input.items.length < 1) {
    throw new Error('Select at least one policy.')
  }
  if (input.items.length > POLICY_BULK_MAX) {
    throw new Error(POLICY_BULK_LIMIT_MESSAGE)
  }
  const seen = new Set<string>()
  for (const item of input.items) {
    if (seen.has(item.id)) {
      throw new Error('Select each policy only once.')
    }
    seen.add(item.id)
    if (input.action === 'delete' && !item.updatedAt) {
      throw new Error('Reload the list before deleting these policies.')
    }
  }
}

export function partitionForBulkToggle<T extends { status: string }>(
  policies: readonly T[],
  action: 'activate' | 'deactivate',
): { eligible: T[]; notApproved: T[]; alreadyTarget: T[] } {
  const target = action === 'activate' ? 'active' : 'inactive'
  const eligible: T[] = []
  const notApproved: T[] = []
  const alreadyTarget: T[] = []
  for (const policy of policies) {
    if (!APPROVED_STATUSES.has(policy.status)) notApproved.push(policy)
    else if (policy.status === target) alreadyTarget.push(policy)
    else eligible.push(policy)
  }
  return { eligible, notApproved, alreadyTarget }
}

export function summarizeBulkResults(results: readonly PolicyBulkResult[]): {
  changedCount: number
  unchangedCount: number
  notFoundCount: number
  failed: PolicyBulkFailure[]
} {
  let changedCount = 0
  let unchangedCount = 0
  let notFoundCount = 0
  const failed: PolicyBulkFailure[] = []
  for (const row of results) {
    if (row.result === 'changed') changedCount += 1
    else if (row.result === 'unchanged') unchangedCount += 1
    else if (row.result === 'not_found') notFoundCount += 1
    else failed.push({ id: row.id, result: row.result })
  }
  return { changedCount, unchangedCount, notFoundCount, failed }
}

function policyNoun(count: number): string {
  return count === 1 ? 'policy' : 'policies'
}

function actionPast(action: PolicyBulkAction): string {
  if (action === 'activate') return 'turned on'
  if (action === 'deactivate') return 'turned off'
  return 'deleted'
}

function actionPresent(action: PolicyBulkAction): string {
  if (action === 'activate') return 'be turned on'
  if (action === 'deactivate') return 'be turned off'
  return 'be deleted'
}

export function bulkBusyLabel(action: PolicyBulkAction, count: number): string {
  const verb = action === 'activate' ? 'Turning on' : action === 'deactivate' ? 'Turning off' : 'Deleting'
  return `${verb} ${count} ${policyNoun(count)}…`
}

export function bulkDoneMessage(action: PolicyBulkAction, changedCount: number, notFoundCount = 0): string {
  const past = actionPast(action)
  if (changedCount === 0 && notFoundCount > 0) {
    return notFoundCount === 1 ? 'That policy was already deleted.' : 'Those policies were already deleted.'
  }
  if (changedCount === 0 && action !== 'delete') {
    return action === 'activate' ? 'Those policies were already on.' : 'Those policies were already off.'
  }
  const base = `${changedCount} ${policyNoun(changedCount)} ${past}`
  if (notFoundCount > 0) {
    return `${base}. ${notFoundCount} ${notFoundCount === 1 ? 'was' : 'were'} already deleted.`
  }
  return base
}

export function bulkPartialNotice(
  action: PolicyBulkAction,
  changedCount: number,
  failedCount: number,
  notFoundCount = 0,
): string {
  const past = actionPast(action)
  const parts: string[] = []
  if (changedCount > 0) parts.push(`${changedCount} ${past}.`)
  parts.push(`${failedCount} not ${past}, still selected.`)
  if (notFoundCount > 0) {
    parts.push(`${notFoundCount} ${notFoundCount === 1 ? 'was' : 'were'} already deleted.`)
  }
  return parts.join(' ')
}

export function bulkLiveSummary(action: PolicyBulkAction, changedCount: number, failedCount: number): string {
  const past = actionPast(action)
  if (failedCount === 0) return `${changedCount} ${past}`
  if (changedCount === 0) return `${failedCount} not ${past}`
  return `${changedCount} ${past}, ${failedCount} not ${past}`
}

export function bulkFailureRowText(
  action: PolicyBulkAction,
  result: PolicyBulkFailure['result'],
): string {
  const prefix = action === 'activate' ? 'Not turned on' : action === 'deactivate' ? 'Not turned off' : 'Not deleted'
  if (result === 'not_approved') return `${prefix}: needs approval`
  if (result === 'changed_since_read') return `${prefix}: just changed by someone`
  return `${prefix}: Zentra couldn’t save it`
}

export function bulkUnknownOutcomeMessage(
  action: PolicyBulkAction,
  count: number,
  refreshFailed = false,
): string {
  const verb = actionPresent(action)
  const lead = count === 1 ? `The policy may ${verb}.` : `Some of the ${count} policies may ${verb}.`
  if (refreshFailed) {
    return `${lead} We couldn’t load the list again. Refresh the page to check.`
  }
  return `${lead} We loaded the list again. Check it first.`
}

export function withBulkRefreshFailed(message: string): string {
  const trimmed = message.trim()
  const sep = trimmed.endsWith('.') ? ' ' : '. '
  return `${trimmed}${sep}Couldn’t refresh the list.`
}
