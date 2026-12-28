import { expect, test } from '@playwright/test'
import { aboutLink, actorRole, describeEntry, detailRows, doneBy, effectNote, outcomeBadge, leftOutNote, outcomeSentence, sentenceText } from '../../../apps/client/src/libs/audit-log/describe'
import type { AuditEntry } from '../../../apps/client/src/libs/audit-log/types'
import { inZone } from '../support/zone'

// Pure checks of the words on the page; no browser.

type Overrides = Omit<Partial<AuditEntry>, 'actor' | 'target'> & { actor?: Partial<AuditEntry['actor']>; target?: Partial<AuditEntry['target']> }

function entry(action: string, { actor, target, ...rest }: Overrides = {}): AuditEntry {
  return {
    id: '1', occurred_at: '2026-12-26T07:05:41Z', category: 'policies', action, outcome: 'succeeded', details: {},
    actor: { kind: 'user', id: 'u1', name: 'Mina', role: 'owner', ...actor },
    target: { type: 'thing', id: 't1', label: 'X', ...target },
    ...rest,
  }
}

const say = (value: AuditEntry) => sentenceText(describeEntry(value))
const change = (before: unknown, after: unknown) => ({ before, after }) as Record<string, unknown>

const sentences: [string, Record<string, unknown>, string][] = [
  ['policy.created', {}, 'Mina created the policy X'],
  ['policy.edited', {}, 'Mina edited X'],
  ['policy.submitted', {}, 'Mina submitted X for approval'],
  ['policy.approved', {}, 'Mina approved X'],
  ['policy.rejected', {}, 'Mina rejected X'],
  ['policy.published', {}, 'Mina published X'],
  ['policy.moved_to_draft', {}, 'Mina moved X back to draft'],
  ['policy.turned_on', {}, 'Mina turned on X'],
  ['policy.turned_off', {}, 'Mina turned off X'],
  ['policy.deleted', {}, 'Mina deleted the policy X'],
  ['policy.exported', { count: 12, total: 12, selection: 'all', missing: 0 }, 'Mina exported 12 policies'],
  ['policy.exported', { count: 1, total: 12, selection: 'picked', missing: 0 }, 'Mina exported 1 policy of 12'],
  ['policy.exported', { count: 11, total: 12, selection: 'picked', missing: 1 }, 'Mina exported 11 policies of 12'],
  ['policy.read_confirmation_turned_on', { before: { read_confirmation_required: false }, after: { read_confirmation_required: true }, read_confirmation_version: 2 }, 'Mina turned on read confirmation for X'],
  ['policy.read_confirmation_turned_off', { before: { read_confirmation_required: true }, after: { read_confirmation_required: false }, read_confirmation_version: 2 }, 'Mina turned off read confirmation for X'],
  ['label.created', {}, 'Mina created the label X'],
  ['label.edited', {}, 'Mina edited the label X'],
  ['label.deleted', { policy_count: 3 }, 'Mina deleted the label X, changing 3 policies'],
  ['label.merged', { into: 'Y', policy_count: 1 }, 'Mina merged the label X into Y, changing 1 policy'],
  ['label.policies_changed', { added: 2, removed: 1 }, 'Mina added the label X to 2 policies and removed it from 1'],
  ['member.invited', { role: 'reviewer' }, 'Mina invited someone as Reviewer'],
  ['member.invite_rotated', {}, 'Mina made a new invitation link'],
  ['member.invite_cancelled', {}, 'Mina cancelled an invitation'],
  ['member.joined', { invited: true }, 'Mina joined the workspace by invitation'],
  ['member.joined', { invited: false }, 'Mina joined the workspace with a join code'],
  ['member.invite_declined', {}, 'Mina declined an invitation'],
  ['member.role_changed', change({ role: 'reviewer' }, { role: 'security_admin' }), 'Mina changed X’s role from Reviewer to Security admin'],
  ['member.disabled', {}, 'Mina disabled X'],
  ['member.enabled', {}, 'Mina enabled X'],
  ['member.removed', {}, 'Mina removed X from the workspace'],
  ['member.left', {}, 'Mina left the workspace'],
  ['member.ownership_transferred', {}, 'Mina transferred ownership to X'],
  ['member.account_relinked', {}, 'Mina moved X’s membership to another account with the same email'],
  ['join_code.created', {}, 'Mina created a join code'],
  ['join_code.revealed', {}, 'Mina revealed a join code'],
  ['join_code.revoked', {}, 'Mina revoked a join code'],
  ['api_key.created', {}, 'Mina created the API key X'],
  ['api_key.revoked', {}, 'Mina revoked the API key X'],
  ['github.connected', {}, 'Mina connected the GitHub account X'],
  ['github.disconnected', {}, 'Mina disconnected the GitHub account X'],
  ['github.repository_linked', {}, 'Mina linked the repository X'],
  ['github.repository_unlinked', {}, 'Mina unlinked the repository X'],
  ['github.app_created', {}, 'Mina created the GitHub App X'],
  ['github.suspended', {}, 'Mina suspended the connection to X'],
  ['github.unsuspended', {}, 'Mina restored the connection to X'],
  ['repository.history_deleted', {}, 'Mina deleted the history of X'],
  ['scanner.setup_pr_opened', {}, 'Mina opened a scanner setup pull request in X'],
  ['scanner.rerun_requested', {}, 'Mina started another scan of X'],
  ['scanner.trust_changed', change({ enabled: false }, { enabled: true }), 'Mina turned on “Trust only the main-branch workflow” for X'],
  ['scanner.trust_changed', change({ enabled: true }, { enabled: false }), 'Mina turned off “Trust only the main-branch workflow” for X'],
  ['scanner.settings_changed', {}, 'Mina changed the scanner settings of X'],
  ['pull_request.merged', {}, 'Mina merged X'],
  ['pull_request.closed', {}, 'Mina closed X'],
  ['pull_request.reopened', {}, 'Mina reopened X'],
  ['review.taken', {}, 'Mina took the review of X'],
  ['review.reassigned', change({ assignee: 'Ada' }, { assignee: 'Sam' }), 'Mina reassigned the review of X from Ada to Sam'],
  ['review.decided', { decision: 'risky' }, 'Mina marked the scan of X as risky'],
  ['review.decision_edited', { before: { decision: 'risky' }, after: { decision: 'safe' }, self_approval: false }, 'Mina changed the decision on X to safe'],
  ['risk_type.added', {}, 'Mina added the risk type X'],
  ['risk_type.removed', {}, 'Mina removed the risk type X'],
  ['training.downloaded', { count: 214, format: 'csv' }, 'Mina started a training data download'],
  ['training.sample_excluded', {}, 'Mina excluded a sample from training'],
  ['training.sample_included', {}, 'Mina included a sample in training'],
  ['training.retention_changed', change({ days: 90 }, { days: 30 }), 'Mina changed how long file text is kept, from 90 days to 30 days'],
  ['training.retention_changed', change({ days: null }, { days: 90 }), 'Mina changed how long file text is kept, from forever to 90 days'],
  ['workspace.audit_started', {}, 'Mina started recording changes. Earlier changes are not in this log'],
  ['workspace.created', {}, 'Mina created the workspace'],
  ['workspace.deleted', {}, 'Mina deleted the workspace'],
  ['workspace.renamed', change({ name: 'Fern' }, { name: 'Fern Labs' }), 'Mina renamed the workspace from Fern to Fern Labs'],
  ['workspace.banner_changed', {}, 'Mina changed the workspace banner'],
  ['workspace.review_setting_changed', { enabled: true }, 'Mina turned on policy approval'],
  ['workspace.review_setting_changed', { enabled: false, returned_to_draft: 2 }, 'Mina turned off policy approval, moving 2 policies back to draft'],
  ['workspace.self_approval_changed', { enabled: true }, 'Mina allowed people deciding on their own pull requests'],
  ['workspace.self_approval_changed', { enabled: false }, 'Mina stopped people deciding on their own pull requests'],
  ['workspace.notification_rules_changed', {}, 'Mina changed the notification rules'],
  ['announcement.created', {}, 'Mina posted an announcement'],
  ['announcement.edited', {}, 'Mina edited an announcement'],
  ['announcement.edited', { reconfirm: true }, 'Mina edited an announcement and asked everyone to confirm again'],
  ['announcement.ended', {}, 'Mina ended an announcement'],
  ['announcement.deleted', {}, 'Mina deleted an announcement'],
  ['audit.exported', { rows: 23, filters: { category: 'labels' } }, 'Mina downloaded 23 entries from the audit log'],
  ['member.renamed', change({ name: 'Mina S' }, { name: 'Mina Sato' }), 'Mina changed their name from Mina S to Mina Sato'],
]

test.describe('Audit log sentences', () => {
  for (const [action, details, expected] of sentences) {
    test(`${action}: ${expected} @regression`, () => {
      expect(say(entry(action, { details }))).toBe(expected)
    })
  }

  test('still reads well when the server stored no details @regression', () => {
    for (const [action] of sentences) {
      const text = say(entry(action))
      expect(text, action).not.toMatch(/undefined|null|NaN|\[object| {2}|_/)
      expect(text.startsWith('Mina '), text).toBe(true)
    }
    expect(say(entry('label.deleted'))).toBe('Mina deleted the label X')
    expect(say(entry('label.merged'))).toBe('Mina merged the label X into another label')
    expect(say(entry('member.role_changed'))).toBe('Mina changed X’s role')
    expect(say(entry('review.decision_edited'))).toBe('Mina changed a decision on X')
    expect(say(entry('training.downloaded'))).toBe('Mina started a training data download')
  })

  test('shows the kind and name of an action it does not know @regression', () => {
    expect(say(entry('workspace.teleported', { category: 'workspace', target: { label: 'Fern' } }))).toBe('Mina · Workspace change: Fern')
    expect(say(entry('billing.paid', { category: 'billing', target: { label: '' } }))).toBe('Mina · Workspace change')
  })

  test('treats an action named like an object property as unknown @regression', () => {
    expect(say(entry('constructor', { category: 'constructor' }))).toBe('Mina · Workspace change: X')
    expect(say(entry('__proto__', { category: 'labels' }))).toBe('Mina · Labels change: X')
  })

  test('says who acted when it was not a person @regression', () => {
    expect(say(entry('github.unsuspended', { actor: { kind: 'webhook', id: null, name: '' } }))).toBe('GitHub restored the connection to X')
    expect(say(entry('workspace.audit_started', { actor: { kind: 'system', id: null, name: '' } }))).toBe('Zentra started recording changes. Earlier changes are not in this log')
    expect(say(entry('member.disabled', { actor: { kind: 'unknown', id: null, name: '' } }))).toBe('Someone unknown disabled X')
  })

  test('names a person who set no name @regression', () => {
    expect(say(entry('member.disabled', { actor: { kind: 'user', id: 'u1', name: ' ' } }))).toBe('Unnamed member disabled X')
    expect(say(entry('member.disabled', { category: 'members', target: { type: 'member', id: 'u2', label: '' } }))).toBe('Mina disabled Unnamed member')
  })

  test('says that GitHub did not finish a change @regression', () => {
    const merge = (action: string, outcome: AuditEntry['outcome']) => say(entry(action, { category: 'pull_requests', outcome }))
    expect(merge('pull_request.merged', 'failed')).toBe('Mina tried to merge X')
    expect(merge('pull_request.closed', 'failed')).toBe('Mina tried to close X')
    expect(merge('pull_request.reopened', 'started')).toBe('Mina asked GitHub to reopen X')
    expect(merge('scanner.rerun_requested', 'started')).toBe('Mina asked GitHub to scan X again')
    expect(merge('scanner.setup_pr_opened', 'started')).toBe('Mina asked GitHub to open a scanner setup pull request in X')
    expect(outcomeSentence(entry('pull_request.merged', { outcome: 'failed' }))).toBe('Failed. GitHub did not make this change.')
    expect(outcomeSentence(entry('pull_request.merged', { outcome: 'started' }))).toBe('Result unknown. Zentra asked GitHub but has no record of the answer. Check the pull request.')
    expect(outcomeSentence(entry('policy.approved'))).toBe('Succeeded')
  })

  test('lists only the stored fields, in words @regression', () => {
    const decided = entry('review.decided', { details: { decision: 'risky', severity: 'high', risk_keys: ['prompt_injection', 'data_leak'], self_approval: false, reason: 'secret words' } })
    expect(detailRows(decided)).toEqual([
      { label: 'Decision', value: 'Risky' },
      { label: 'Severity', value: 'High' },
      { label: 'Risk types', value: 'Prompt injection, Data leak' },
      { label: 'Own pull request', value: 'No' },
    ])
    expect(leftOutNote(decided)).toBe('The written reason and the scanned text are in the review, not in the log.')
    expect(detailRows(entry('member.role_changed', { details: change({ role: 'reviewer' }, { role: 'security_admin' }) }))).toEqual([{ label: 'Role', before: 'Reviewer', after: 'Security admin' }])
  })

  test('shows the agreed server values in words @regression', () => {
    const rows = (action: string, details: Record<string, unknown>) => detailRows(entry(action, { details }))
    expect(rows('policy.edited', { changed_fields: ['name', 'labels'], changed_fields_total: 2, before: { name: 'Old', labels: ['a'], labels_total: 1 }, after: { name: 'New', labels: ['a', 'b'], labels_total: 23 } })).toEqual([
      { label: 'Changed', value: 'Name, Labels' },
      { label: 'Name', before: 'Old', after: 'New' },
      { label: 'Labels', before: 'a', after: 'a, b and 21 more' },
    ])
    expect(rows('api_key.created', { scopes: ['policies:read'], scopes_total: 4 })).toEqual([{ label: 'Key type', value: 'Regular and 3 more' }])
    expect(rows('review.decided', { risk_keys: ['prompt-injection'], risk_keys_total: 1 })).toEqual([{ label: 'Risk types', value: 'Prompt injection' }])
    expect(rows('scanner.setup_pr_opened', { version: '1.4.0', mode: 'full-scan', pr_number: 57 })).toEqual([
      { label: 'Pull request', value: '#57' }, { label: 'Mode', value: 'Full scan' }, { label: 'Version', value: '1.4.0' },
    ])
    expect(rows('scanner.setup_pr_opened', { mode: 'pr' })).toEqual([{ label: 'Mode', value: 'Changes in a pull request' }])
    expect(rows('label.edited', { changed_fields: ['description'], changed_fields_total: 1 })).toEqual([{ label: 'Changed', value: 'Description' }])
    expect(rows('member.account_relinked', change({ account_id: '1a2b' }, { account_id: '3c4d' }))).toEqual([{ label: 'Account ID', before: '1a2b', after: '3c4d' }])
    expect(rows('member.renamed', change({ name: 'Mina S' }, { name: 'Mina Sato' }))).toEqual([{ label: 'Name', before: 'Mina S', after: 'Mina Sato' }])
    expect(rows('github.connected', { account: 'fern', approved_by: 'octocat' })).toEqual([{ label: 'Account', value: 'fern' }, { label: 'Approved by', value: 'octocat' }])
    expect(rows('audit.exported', { rows: 8, filters: {} })).toEqual([{ label: 'Entries', value: '8' }])
    expect(say(entry('audit.exported'))).toBe('Mina downloaded entries from the audit log')
    expect(say(entry('policy.exported'))).toBe('Mina exported policies')
    expect(detailRows(entry('policy.exported', { details: { count: 12, total: 12, selection: 'all', missing: 0 } }))).toEqual([
      { label: 'Exported', value: '12' },
      { label: 'Total in workspace', value: '12' },
      { label: 'Which policies', value: 'All policies' },
    ])
    expect(detailRows(entry('policy.exported', { details: { count: 11, total: 12, selection: 'picked', missing: 1 } }))).toEqual([
      { label: 'Exported', value: '11' },
      { label: 'Total in workspace', value: '12' },
      { label: 'Which policies', value: 'Filtered or selected' },
      { label: 'Deleted meanwhile', value: '1' },
    ])
    expect(aboutLink(entry('policy.exported', { target: { type: 'workspace', id: 'w1', label: 'Northwind Security' } }))).toBeNull()
    expect(say(entry('review.decision_edited', { details: change({ decision: 'risky' }, { decision: 'safe' }) }))).toBe('Mina changed the decision on X to safe')
    // Any entry that GitHub caused may carry the delivery it came with; only the details show it.
    expect(rows('member.disabled', { delivery_id: '72d3-11' })).toEqual([{ label: 'GitHub delivery', value: '72d3-11' }])
    expect(say(entry('github.suspended', { details: { delivery_id: '72d3-11' } }))).not.toContain('72d3')
  })

  test('says when a value was removed or first set, never showing the old one as current @regression', () => {
    const rows = (before: Record<string, unknown>, after: Record<string, unknown>) => detailRows(entry('policy.edited', { details: change(before, after) }))
    expect(rows({ effective_until: '2027-01-15' }, { effective_until: null })).toEqual([{ label: 'Effective until', before: '15 January 2027', after: 'None' }])
    expect(rows({ labels: ['a'], labels_total: 1 }, { labels: [], labels_total: 0 })).toEqual([{ label: 'Labels', before: 'a', after: 'None' }])
    expect(rows({ effective_from: null }, { effective_from: '2027-01-15' })).toEqual([{ label: 'Effective from', before: 'None', after: '15 January 2027' }])
    expect(detailRows(entry('review.taken', { details: change({ assignee: null }, { assignee: 'Mina' }) }))).toEqual([{ label: 'Reviewer', before: 'None', after: 'Mina' }])
    expect(rows({ labels: [] }, { labels: null })).toEqual([])
    // A value of the wrong shape is not an empty one.
    expect(rows({ severity: 'high' }, { severity: { nested: true } })).toEqual([{ label: 'Severity', value: 'High' }])
  })

  test('reads a date with no time as that calendar day, wherever the reader is @regression', () => {
    const shown = (zone: string, action: string, details: Record<string, unknown>) => inZone(zone, () => detailRows(entry(action, { details })))
    for (const zone of ['America/New_York', 'Asia/Bangkok', 'Pacific/Kiritimati']) {
      expect(shown(zone, 'policy.created', { effective_from: '2027-01-15' }), zone).toEqual([{ label: 'Effective from', value: '15 January 2027' }])
    }
    expect(shown('America/New_York', 'policy.created', { effective_from: '2027-02-30' })).toEqual([])
    // A full time is still read in the reader's zone.
    expect(shown('America/New_York', 'api_key.created', { expires_at: '2027-01-15T00:00:00Z' })).toEqual([{ label: 'Expires', value: '14 January 2027' }])
  })

  test('never reads an unfinished change as failed or done @regression', () => {
    for (const action of ['policy.approved', 'github.disconnected', 'training.downloaded']) {
      const unfinished = entry(action, { outcome: 'started' })
      expect(outcomeBadge(unfinished), action).toBe('Result unknown')
      expect(outcomeSentence(unfinished), action).toBe('Result unknown.')
      expect(say(unfinished), action).toContain(' change')
    }
    expect(outcomeBadge(entry('pull_request.merged', { outcome: 'started' }))).toBe('Result unknown')
  })

  test('says GitHub removed access to a repository, not that the person unlinked it @regression', () => {
    const removed = entry('github.repository_unlinked', { details: { reason: 'removed_on_github' } })
    expect(say(removed)).toBe('GitHub removed access to the repository X')
    expect(doneBy(removed)).toBe('GitHub removed the access. Zentra noticed it during an action by Mina.')
    expect(actorRole(removed)).toBeNull()
    expect(detailRows(removed)).toEqual([{ label: 'Why', value: 'GitHub removed access' }])
    expect(say(entry('github.repository_unlinked'))).toBe('Mina unlinked the repository X')
  })

  // The server's shapes for an edited decision: `before` and `after` are always there, even empty, and the
  // decision is repeated beside them when it did not change.
  const edited = (before: Record<string, unknown>, after: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    entry('review.decision_edited', { details: { before, after, self_approval: false, ...extra } })
  const risks = (...keys: string[]) => ({ risk_keys: keys, risk_keys_total: keys.length })

  test('says when only the written reason of a decision changed @regression', () => {
    const reworded = edited({}, {}, { decision: 'risky', reason_changed: true })
    expect(say(reworded)).toBe('Mina changed the reason of a decision on X')
    expect(detailRows(reworded)).toEqual([
      { label: 'Decision', value: 'Risky' },
      { label: 'Own pull request', value: 'No' },
      { label: 'Written reason', value: 'Changed' },
    ])
  })

  test('names the new decision only when the decision changed @regression', () => {
    expect(say(edited({ decision: 'safe', severity: 'info', ...risks() }, { decision: 'risky', severity: 'high', ...risks('secret-leak') }))).toBe('Mina changed the decision on X to risky')
    expect(say(edited({ severity: 'high' }, { severity: 'medium' }, { decision: 'risky' }))).toBe('Mina changed the severity of a decision on X')
    expect(say(edited(risks('secret-leak'), risks('secret-leak', 'data-leak'), { decision: 'risky' }))).toBe('Mina changed the risk types of a decision on X')
    expect(say(edited({ severity: 'high', ...risks('secret-leak') }, { severity: 'low', ...risks() }, { decision: 'risky' }))).toBe('Mina changed the severity and risk types of a decision on X')
    // The same decision saved for a newer scan.
    expect(say(edited({}, {}, { decision: 'risky' }))).toBe('Mina saved the same decision on X again')
  })

  test('never lists a key, code, email, or text the server should not have sent @regression', () => {
    const hostile = { key: 'zk_live_abc', prefix: 'zk_', hash: 'deadbeef', code: 'JOIN-1234', code_id: 'c1', email: 'a@b.co', content: 'policy text', note: 'a note', reason: 'why', definition: 'def', sample_id: 's1' }
    for (const [action] of sentences) {
      const shown = JSON.stringify(detailRows(entry(action, { details: hostile }))) + say(entry(action, { details: hostile }))
      expect(shown, action).not.toMatch(/zk_|deadbeef|JOIN-1234|a@b\.co|policy text|a note|"why"|"def"/)
    }
  })

  test('reads an unset scanner setting as the default, not as nothing @regression', () => {
    const settings = change({ workflow_path: null, version: '1.4.0' }, { workflow_path: '.github/workflows/scan.yml', version: null })
    expect(detailRows(entry('scanner.settings_changed', { details: settings }))).toEqual([
      { label: 'Version', before: '1.4.0', after: 'Default' },
      { label: 'Workflow file', before: 'Default', after: '.github/workflows/scan.yml' },
    ])
  })

  test('says when submitting took a policy out of force @regression', () => {
    const submitted = (before: string, after: string, outcome: AuditEntry['outcome'] = 'succeeded') =>
      effectNote(entry('policy.submitted', { outcome, details: { version: 2, ...change({ status: before }, { status: after }) } }))
    expect(submitted('active', 'pending')).toBe('Submitting it took this policy out of force.')
    expect(submitted('draft', 'pending')).toBeNull()
    expect(submitted('active', 'pending', 'failed')).toBeNull()
    expect(effectNote(entry('policy.turned_off', { details: change({ status: 'active' }, { status: 'inactive' }) }))).toBeNull()
  })

  test('calls the thing behind a GitHub entry what it is @regression', () => {
    const about = (action: string) => aboutLink(entry(action, { target: { label: 'fernwood' } }))?.label
    expect(about('github.connected')).toBe('All entries about this GitHub account')
    expect(about('github.suspended')).toBe('All entries about this GitHub account')
    expect(about('github.app_created')).toBe('All entries about this GitHub App')
    expect(about('github.repository_linked')).toBe('All entries about this repository')
  })

  test('uses the words of the rest of the app, never a stored key @regression', () => {
    expect(detailRows(entry('api_key.revoked', { details: { scopes: ['scanner:policies:read'] } }))).toEqual([{ label: 'Key type', value: 'Scanner' }])
    expect(detailRows(entry('label.edited', { details: { changed_fields: ['name', 'color'] } }))).toEqual([{ label: 'Changed', value: 'Name, Colour' }])
  })

  test('does not count policies that were not changed @regression', () => {
    expect(say(entry('label.deleted', { details: { policy_count: 0 } }))).toBe('Mina deleted the label X')
    expect(say(entry('label.merged', { details: { into: 'Y', policy_count: 0 } }))).toBe('Mina merged the label X into Y')
    expect(say(entry('label.policies_changed', { details: { added: 2, removed: 0 } }))).toBe('Mina added the label X to 2 policies')
    expect(say(entry('label.policies_changed', { details: { added: 0, removed: 1 } }))).toBe('Mina removed the label X from 1 policy')
  })

  test('leaves out empty and wrongly shaped values @regression', () => {
    const odd = entry('policy.created', { details: { version: null, status: '', severity: { nested: true } } })
    expect(detailRows(odd)).toEqual([])
    expect(detailRows(entry('api_key.created', { details: { scopes: [], expires_at: 'not a date' } }))).toEqual([])
  })
})
