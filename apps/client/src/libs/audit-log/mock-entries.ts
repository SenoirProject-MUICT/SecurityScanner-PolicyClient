import type { AuditActorKind, AuditEntry, AuditOutcome } from './types'

/** Made-up people and things: one sample entry of every action, newest first. */
type Actor = [kind: AuditActorKind, id: string | null, name: string, role: string | null]

const owen: Actor = ['user', 'mock-actor-owen', 'Owen Hart', 'owner']
const mina: Actor = ['user', 'mock-actor-mina', 'Mina Sato', 'security_admin']
const tomas: Actor = ['user', 'mock-actor-tomas', 'Tomás Rivera', 'security_admin']
const lena: Actor = ['user', 'mock-actor-lena', 'Lena Fischer', 'reviewer']
const jonas: Actor = ['user', 'mock-actor-jonas', 'Jonas Okafor', 'security_admin']
const github: Actor = ['webhook', null, '', null]
const zentra: Actor = ['system', null, '', null]
const unknown: Actor = ['unknown', null, '', null]

type Sample = [actor: Actor, action: string, label?: string, details?: Record<string, unknown>, outcome?: AuditOutcome]

const changed = (before: Record<string, unknown>, after: Record<string, unknown>) => ({ before, after })

const samples: Sample[] = [
  [mina, 'policy.approved', 'Block secrets in skills', { version: 3, self_approved: false, has_note: true }],
  [owen, 'member.role_changed', 'Priya Nair', changed({ role: 'reviewer' }, { role: 'security_admin' })],
  [owen, 'policy.turned_off', 'Require signed commits', changed({ status: 'active' }, { status: 'inactive' })],
  [mina, 'pull_request.merged', 'skills-library #91', { repository: 'fernwood-labs/skills-library', number: 91, method: 'squash' }, 'failed'],
  [tomas, 'review.decided', 'payments-api #214', { decision: 'risky', severity: 'high', risk_keys: ['prompt-injection', 'data-leak'], self_approval: false }],
  [mina, 'label.merged', 'secrets', { into: 'credentials', policy_count: 12 }],
  [owen, 'api_key.created', 'Nightly policy sync', { scopes: ['policies:read'] }],
  [github, 'github.unsuspended', 'fernwood-labs'],
  [tomas, 'policy.submitted', 'No customer data in prompts', { version: 1, has_note: false }],
  [lena, 'member.joined', 'Lena Fischer', { role: 'reviewer', invited: false }],
  [owen, 'join_code.revealed', '', {}],
  [mina, 'pull_request.merged', 'skills-library #88', { repository: 'fernwood-labs/skills-library', number: 88, method: 'merge' }, 'started'],
  [owen, 'github.repository_linked', 'fernwood-labs/payments-api'],
  [mina, 'training.downloaded', '', { format: 'csv', count: 214 }],
  [tomas, 'policy.deleted', 'Tool allow list', { version: 4, status: 'inactive' }],
  [owen, 'repository.history_deleted', 'fernwood-labs/old-agents', { review_count: 18 }],
  [owen, 'scanner.trust_changed', 'skills-library', changed({ enabled: false }, { enabled: true })],
  [owen, 'training.retention_changed', '', changed({ days: null }, { days: 90 })],
  [owen, 'member.removed', 'Jonas Okafor', { role: 'security_admin' }],
  [jonas, 'api_key.revoked', 'Old build server', { scopes: ['scanner:policies:read'] }],
  [unknown, 'scanner.settings_changed', 'skills-library', changed({ check_name: 'scan' }, { check_name: 'security-scan' })],
  [owen, 'member.disabled', 'Lena Fischer', changed({ status: 'active' }, { status: 'disabled' })],
  [owen, 'member.enabled', 'Lena Fischer', changed({ status: 'disabled' }, { status: 'active' })],
  [mina, 'policy.created', 'Block secrets in skills', { version: 1, status: 'draft', severity: 'high' }],
  [mina, 'policy.edited', 'Block secrets in skills', { changed_fields: ['severity', 'labels'], before: { version: 1, severity: 'medium' }, after: { version: 2, severity: 'high' } }],
  [tomas, 'policy.rejected', 'Model allow list', { version: 2, has_note: true }],
  [mina, 'policy.published', 'Prompt logging', changed({ status: 'draft' }, { status: 'active' })],
  [mina, 'policy.moved_to_draft', 'Prompt logging', changed({ status: 'active' }, { status: 'draft' })],
  [mina, 'policy.turned_on', 'Require signed commits', changed({ status: 'inactive' }, { status: 'active' })],
  [mina, 'label.created', 'credentials', { name: 'credentials', color: 'amber' }],
  [mina, 'label.edited', 'credentials', changed({ name: 'creds' }, { name: 'credentials' })],
  [mina, 'label.deleted', 'legacy', { policy_count: 3 }],
  [mina, 'label.policies_changed', 'compliance', { added: 4, removed: 1 }],
  [owen, 'member.invited', '', { role: 'reviewer' }],
  [owen, 'member.invite_rotated', '', { role: 'reviewer' }],
  [owen, 'member.invite_cancelled', '', { role: 'reviewer' }],
  [zentra, 'member.invite_declined', '', { role: 'reviewer' }],
  [jonas, 'member.left', 'Jonas Okafor', { role: 'security_admin' }],
  [owen, 'member.ownership_transferred', 'Owen Hart', changed({ owner: 'Ada Kim' }, { owner: 'Owen Hart' })],
  [zentra, 'member.account_relinked', 'Priya Nair', changed({ account_id: 'mock-account-old' }, { account_id: 'mock-account-new' })],
  [lena, 'member.renamed', 'Lena Fischer', changed({ name: 'Lena F.' }, { name: 'Lena Fischer' })],
  [owen, 'join_code.created', '', { expires_at: '2027-01-15T00:00:00Z' }],
  [owen, 'join_code.revoked', '', {}],
  [owen, 'github.app_created', 'Zentra for Fernwood'],
  [owen, 'github.connected', 'fernwood-labs', { account: 'fernwood-labs' }],
  [owen, 'github.disconnected', 'fernwood-archive', { account: 'fernwood-archive' }],
  [github, 'github.suspended', 'fernwood-labs'],
  [owen, 'github.repository_unlinked', 'fernwood-labs/old-agents'],
  [mina, 'scanner.setup_pr_opened', 'payments-api', { version: '1.4.0', mode: 'full-scan', pr_number: 57 }],
  [mina, 'pull_request.closed', 'payments-api #198', { repository: 'fernwood-labs/payments-api', number: 198 }],
  [mina, 'pull_request.reopened', 'payments-api #198', { repository: 'fernwood-labs/payments-api', number: 198 }],
  [tomas, 'review.taken', 'payments-api #214', changed({ assignee: null }, { assignee: 'Tomás Rivera' })],
  [owen, 'review.reassigned', 'payments-api #209', changed({ assignee: 'Mina Sato' }, { assignee: 'Tomás Rivera' })],
  [tomas, 'review.decision_edited', 'payments-api #209', { ...changed({ decision: 'risky', severity: 'high' }, { decision: 'safe', severity: 'low' }), self_approval: false }],
  [owen, 'risk_type.added', 'Data leak', { key: 'data-leak' }],
  [owen, 'risk_type.removed', 'Old rule', { key: 'old-rule' }],
  [mina, 'training.sample_excluded', '', {}],
  [mina, 'training.sample_included', '', {}],
  [owen, 'workspace.review_setting_changed', '', { enabled: false, returned_to_draft: 2 }],
  [owen, 'workspace.self_approval_changed', '', { enabled: false }],
  [owen, 'workspace.notification_rules_changed', ''],
  [owen, 'workspace.banner_changed', ''],
  [owen, 'workspace.renamed', 'Fernwood Labs', changed({ name: 'Fernwood' }, { name: 'Fernwood Labs' })],
  [owen, 'workspace.created', 'Fernwood'],
  [owen, 'workspace.deleted', 'Fernwood sandbox'],
  [mina, 'audit.exported', '', { rows: 23, filters: {} }],
  [zentra, 'workspace.audit_started', ''],
]

const categories: Record<string, string> = {
  policy: 'policies', label: 'labels', member: 'members', join_code: 'join_codes', api_key: 'api_keys', github: 'github',
  repository: 'github', scanner: 'scanner', pull_request: 'pull_requests', review: 'reviews', risk_type: 'reviews',
  training: 'training', workspace: 'workspace', audit: 'audit',
}

/** The minutes before `now` of each entry: close together at first, then further apart into past days. */
const minutesAgo = (index: number) => 3 + index * 47 + Math.max(0, index - 14) * 190

export function sampleEntries(now: Date): AuditEntry[] {
  return samples.map(([[kind, id, name, role], action, label = '', details = {}, outcome = 'succeeded'], index) => {
    const family = action.split('.')[0]
    return {
      id: String(1900 - index),
      occurred_at: new Date(now.getTime() - minutesAgo(index) * 60_000).toISOString(),
      actor: { kind, id, name, role },
      category: categories[family],
      action,
      outcome,
      target: { type: family, id: label ? `mock-target-${index}` : null, label },
      details,
    }
  })
}
