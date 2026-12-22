import type { PolicySeverity } from './types'

export const POLICY_SEVERITIES: PolicySeverity[] = ['low', 'medium', 'high']

/** Policies and versions saved before severity existed have none, and read as medium. */
export function policySeverity(record: { severity?: PolicySeverity }): PolicySeverity {
  return record.severity ?? 'medium'
}
