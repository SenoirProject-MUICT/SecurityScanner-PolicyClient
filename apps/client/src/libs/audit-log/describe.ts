import { findApiKeyType } from '../api-keys/describe'
import type { ApiKeyScope } from '../api-keys/types'
import { roleLabels } from '../workspaces/permissions'
import { dayStart } from './dates'
import type { AuditEntry } from './types'

/**
 * The words for an audit entry, built from its action, target name and details. Only the fields named here are
 * ever read, so nothing else the server might send reaches the page.
 *
 * `details` is either flat (`{ policy_count: 3 }`) or a change (`{ before: { role }, after: { role } }`).
 */
export type SentencePart = { text: string; strong?: boolean }
export type DetailRow = { label: string; value: string } | { label: string; before: string; after: string }

const CATEGORIES: [string, string][] = [
  ['policies', 'Policies'], ['labels', 'Labels'], ['members', 'Members'], ['join_codes', 'Join codes'],
  ['api_keys', 'API keys'], ['github', 'GitHub'], ['scanner', 'Scanner'], ['pull_requests', 'Pull requests'],
  ['reviews', 'Security reviews'], ['training', 'Training data'], ['workspace', 'Workspace'],
  ['announcements', 'Announcements'], ['audit', 'Audit log'],
]
const categoryNames = new Map(CATEGORIES)

export const auditCategories = CATEGORIES.map(([value, label]) => ({ value, label }))
export const categoryLabel = (category: string) => categoryNames.get(category) ?? 'Workspace'

type Details = Record<string, unknown>
const isRecord = (value: unknown): value is Details => typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null
const words = (value: string) => {
  const spaced = value.replaceAll('_', ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
const word = (value: unknown) => { const found = text(value); return found === null ? null : words(found) }
/** The server caps a long list and sends how many there were beside it. */
const list = (value: unknown, one: (item: unknown) => string | null, total?: unknown) => {
  const items = Array.isArray(value) ? value.map(one).filter((item) => item !== null) : []
  if (!items.length) return null
  const rest = (number(total) ?? 0) - (value as unknown[]).length
  return `${items.join(', ')}${rest > 0 ? ` and ${rest.toLocaleString('en-US')} more` : ''}`
}
const yesNo = (yes: string, no: string) => (value: unknown) => typeof value === 'boolean' ? (value ? yes : no) : null
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
const days = (value: unknown) => { if (value === null) return 'forever'; const found = number(value); return found === null ? null : plural(found, 'day') }
const count = (value: unknown) => number(value)?.toLocaleString('en-US') ?? null
const day = (value: unknown) => {
  const found = text(value)
  if (found === null) return null
  // A date with no time is a calendar day; read as a moment it would be the day before, west of UTC.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(found) ? dayStart(found) : new Date(found)
  return !date || Number.isNaN(date.getTime()) ? null : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
}
const role = (value: unknown) => {
  const found = text(value)
  if (found === null) return null
  return Object.hasOwn(roleLabels, found) ? roleLabels[found as keyof typeof roleLabels] : words(found)
}
const method = (value: unknown) => value === 'merge' ? 'Merge commit' : word(value)
const scanModes = new Map([['pr', 'Changes in a pull request'], ['full-scan', 'Full scan']])
const mode = (value: unknown) => { const found = text(value); return found === null ? null : scanModes.get(found) ?? words(found) }
/** The training page's names for its download formats. */
const formatNames = new Map([['messages', 'chat messages'], ['sharegpt', 'ShareGPT conversations'], ['alpaca', 'Alpaca'], ['csv', 'CSV'], ['full', 'full records']])
const format = (value: unknown) => { const found = text(value); return found === null ? null : formatNames.get(found) ?? found }
const githubReasons = new Map([['removed_on_github', 'GitHub removed access'], ['disconnected_by_user', 'Disconnected in Zentra'], ['app_uninstalled', 'App uninstalled on GitHub']])
const githubReason = (value: unknown) => { const found = text(value); return found === null ? null : githubReasons.get(found) ?? words(found) }
const riskKey = (value: unknown) => word(text(value)?.replaceAll('-', ' '))

const part = (details: Details, side: 'before' | 'after') => { const found = details[side]; return isRecord(found) ? found : {} }
const after = (details: Details, key: string) => { const changed = part(details, 'after'); return key in changed ? changed[key] : details[key] }
const before = (details: Details, key: string) => part(details, 'before')[key]

const strong = (value: string): SentencePart => ({ text: value, strong: true })
const plain = (value: string): SentencePart => ({ text: value })

/** A person who never set a name is still someone: their ID in the details says which one. */
export const personName = (name: string) => name.trim() || 'Unnamed member'

/** GitHub took the repository away. Whoever's action noticed it did not unlink it. */
const removedByGitHub = (entry: AuditEntry) => entry.action === 'github.repository_unlinked' && entry.details.reason === 'removed_on_github'
/** Who the entry says did it. */
export const actingKind = (entry: AuditEntry) => removedByGitHub(entry) ? 'webhook' : entry.actor.kind

export function actorName(entry: AuditEntry) {
  const { name } = entry.actor
  const kind = actingKind(entry)
  if (kind === 'webhook') return 'GitHub'
  if (kind === 'system') return 'Zentra'
  if (kind === 'api_key') return name || 'An API key'
  if (kind === 'user') return personName(name)
  return 'Someone unknown'
}

/** What GitHub was asked to do, for a change that did not finish or has no known end. */
const githubRequests = new Map<string, [verb: string, rest: string]>([
  ['pull_request.merged', ['merge ', '']],
  ['pull_request.closed', ['close ', '']],
  ['pull_request.reopened', ['reopen ', '']],
  ['scanner.setup_pr_opened', ['open a scanner setup pull request in ', '']],
  ['scanner.rerun_requested', ['scan ', ' again']],
])

type Sentence = (x: SentencePart, details: Details) => SentencePart[]
/** `verb X` */
const about = (lead: string, tail = ''): Sentence => (x) => [plain(lead), x, ...(tail ? [plain(tail)] : [])]
const alone = (value: string): Sentence => () => [plain(value)]
const changing = (details: Details) => {
  const policies = number(details.policy_count)
  return policies ? [plain(`, changing ${plural(policies, 'policy', 'policies')}`)] : []
}
/** `lead from A to B`, or only the lead when either side is missing. */
function fromTo(details: Details, key: string, one: (value: unknown) => string | null, name: (value: string) => SentencePart = plain) {
  const old = one(before(details, key))
  const next = one(after(details, key))
  return old === null || next === null ? [] : [plain(' from '), name(old), plain(' to '), name(next)]
}
const decision = (details: Details) => text(after(details, 'decision'))?.toLowerCase() ?? null

const sentences = new Map<string, Sentence>([
  ['policy.created', about('created the policy ')],
  ['policy.edited', about('edited ')],
  ['policy.submitted', about('submitted ', ' for approval')],
  ['policy.approved', about('approved ')],
  ['policy.rejected', about('rejected ')],
  ['policy.published', about('published ')],
  ['policy.moved_to_draft', about('moved ', ' back to draft')],
  ['policy.turned_on', about('turned on ')],
  ['policy.turned_off', about('turned off ')],
  ['policy.read_confirmation_turned_on', about('turned on read confirmation for ')],
  ['policy.read_confirmation_turned_off', about('turned off read confirmation for ')],
  ['policy.deleted', about('deleted the policy ')],
  ['policy.exported', (_, details) => {
    const exported = number(details.count)
    if (exported === null) return [plain('exported policies')]
    const label = plural(exported, 'policy', 'policies')
    const total = number(details.total)
    if (details.selection === 'picked' && total !== null && exported < total) {
      return [plain('exported '), strong(label), plain(` of ${total.toLocaleString('en-US')}`)]
    }
    return [plain('exported '), strong(label)]
  }],
  ['label.created', about('created the label ')],
  ['label.edited', about('edited the label ')],
  ['label.deleted', (x, details) => [plain('deleted the label '), x, ...changing(details)]],
  ['label.merged', (x, details) => {
    const into = text(details.into)
    return [plain('merged the label '), x, plain(' into '), into ? strong(into) : plain('another label'), ...changing(details)]
  }],
  ['label.policies_changed', (x, details) => {
    const added = number(details.added)
    const removed = number(details.removed)
    if (added === null || removed === null || !(added || removed)) return [plain('changed the policies of the label '), x]
    if (!added) return [plain('removed the label '), x, plain(` from ${plural(removed, 'policy', 'policies')}`)]
    const also = removed ? ` and removed it from ${removed.toLocaleString('en-US')}` : ''
    return [plain('added the label '), x, plain(` to ${plural(added, 'policy', 'policies')}${also}`)]
  }],
  ['member.invited', (_, details) => {
    const invited = role(after(details, 'role'))
    return [plain(invited ? `invited someone as ${invited}` : 'invited someone')]
  }],
  ['member.invite_rotated', alone('made a new invitation link')],
  ['member.invite_cancelled', alone('cancelled an invitation')],
  ['member.joined', (_, details) => [plain(details.invited === true ? 'joined the workspace by invitation' : details.invited === false ? 'joined the workspace with a join code' : 'joined the workspace')]],
  ['member.invite_declined', alone('declined an invitation')],
  ['member.renamed', (_, details) => [plain('changed their name'), ...fromTo(details, 'name', text, strong)]],
  ['member.role_changed', (x, details) => [plain('changed '), x, plain('’s role'), ...fromTo(details, 'role', role)]],
  ['member.disabled', about('disabled ')],
  ['member.enabled', about('enabled ')],
  ['member.removed', about('removed ', ' from the workspace')],
  ['member.left', alone('left the workspace')],
  ['member.ownership_transferred', about('transferred ownership to ')],
  ['member.account_relinked', about('moved ', '’s membership to another account with the same email')],
  ['join_code.created', alone('created a join code')],
  ['join_code.revealed', alone('revealed a join code')],
  ['join_code.revoked', alone('revoked a join code')],
  ['api_key.created', about('created the API key ')],
  ['api_key.revoked', about('revoked the API key ')],
  ['github.connected', about('connected the GitHub account ')],
  ['github.disconnected', about('disconnected the GitHub account ')],
  ['github.repository_linked', about('linked the repository ')],
  ['github.repository_unlinked', about('unlinked the repository ')],
  ['github.app_created', about('created the GitHub App ')],
  ['github.suspended', about('suspended the connection to ')],
  ['github.unsuspended', about('restored the connection to ')],
  ['repository.history_deleted', about('deleted the history of ')],
  ['scanner.setup_pr_opened', about('opened a scanner setup pull request in ')],
  ['scanner.rerun_requested', about('started another scan of ')],
  ['scanner.trust_changed', (x, details) => {
    const on = after(details, 'enabled')
    const verb = on === true ? 'turned on' : on === false ? 'turned off' : 'changed'
    return [plain(`${verb} “Trust only the main-branch workflow” for `), x]
  }],
  ['scanner.settings_changed', about('changed the scanner settings of ')],
  ['pull_request.merged', about('merged ')],
  ['pull_request.closed', about('closed ')],
  ['pull_request.reopened', about('reopened ')],
  ['review.taken', about('took the review of ')],
  ['review.reassigned', (x, details) => [plain('reassigned the review of '), x, ...fromTo(details, 'assignee', text, strong)]],
  ['review.decided', (x, details) => {
    const found = decision(details)
    return found ? [plain('marked the scan of '), x, plain(` as ${found}`)] : [plain('decided on the scan of '), x]
  }],
  ['review.decision_edited', (x, details) => {
    // `after` holds only what changed and may be empty; an unchanged decision is sent beside it.
    const changed = details.after
    if (!isRecord(changed)) return [plain('changed a decision on '), x]
    const found = text(changed.decision)?.toLowerCase()
    if (found) return [plain('changed the decision on '), x, plain(` to ${found}`)]
    const what = [...('severity' in changed ? ['severity'] : []), ...('risk_keys' in changed ? ['risk types'] : [])]
    if (what.length) return [plain(`changed the ${what.join(' and ')} of a decision on `), x]
    if (details.reason_changed === true) return [plain('changed the reason of a decision on '), x]
    return [plain('saved the same decision on '), x, plain(' again')]
  }],
  ['risk_type.added', about('added the risk type ')],
  ['risk_type.removed', about('removed the risk type ')],
  // Recorded when the download starts: whether the file arrived is not known.
  ['training.downloaded', alone('started a training data download')],
  ['training.sample_excluded', alone('excluded a sample from training')],
  ['training.sample_included', alone('included a sample in training')],
  ['training.retention_changed', (_, details) => {
    const change = fromTo(details, 'days', days)
    return [plain(`changed how long file text is kept${change.length ? ',' : ''}`), ...change]
  }],
  ['workspace.audit_started', alone('started recording changes. Earlier changes are not in this log')],
  ['workspace.created', alone('created the workspace')],
  ['workspace.deleted', alone('deleted the workspace')],
  ['workspace.renamed', (_, details) => [plain('renamed the workspace'), ...fromTo(details, 'name', text, strong)]],
  ['workspace.banner_changed', alone('changed the workspace banner')],
  ['workspace.review_setting_changed', (_, details) => {
    const on = after(details, 'enabled')
    const moved = number(details.returned_to_draft)
    const verb = on === true ? 'turned on' : on === false ? 'turned off' : 'changed'
    return [plain(`${verb} policy approval${on === false && moved ? `, moving ${plural(moved, 'policy', 'policies')} back to draft` : ''}`)]
  }],
  ['workspace.self_approval_changed', (_, details) => {
    const on = after(details, 'enabled')
    if (typeof on !== 'boolean') return [plain('changed who may decide on their own pull requests')]
    return [plain(`${on ? 'allowed' : 'stopped'} people deciding on their own pull requests`)]
  }],
  ['workspace.notification_rules_changed', alone('changed the notification rules')],
  ['announcement.created', alone('posted an announcement')],
  ['announcement.edited', (_, details) => [plain(details.reconfirm === true ? 'edited an announcement and asked everyone to confirm again' : 'edited an announcement')]],
  ['announcement.ended', alone('ended an announcement')],
  ['announcement.deleted', alone('deleted an announcement')],
  ['audit.exported', (_, details) => {
    const rows = number(details.rows)
    return [plain(`downloaded ${rows === null ? 'entries' : plural(rows, 'entry', 'entries')} from the audit log`)]
  }],
])

/** The sentence of a row. It starts with the actor's name; the names in it are marked. */
export function describeEntry(entry: AuditEntry): SentencePart[] {
  const actor = strong(actorName(entry))
  const x = strong(entry.category === 'members' ? personName(entry.target.label) : entry.target.label || '(no name)')
  const request = entry.outcome === 'succeeded' ? undefined : githubRequests.get(entry.action)
  if (request) return [actor, plain(entry.outcome === 'failed' ? ' tried to ' : ' asked GitHub to '), plain(request[0]), x, ...(request[1] ? [plain(request[1])] : [])]
  if (removedByGitHub(entry)) return [actor, plain(' removed access to the repository '), x]
  // A change with no known result must not read as done, so it only says what it was about.
  const sentence = entry.outcome === 'started' ? undefined : sentences.get(entry.action)
  if (!sentence) {
    const kind = `${categoryLabel(entry.category)} change`
    return [actor, plain(` · ${kind}`), ...(entry.target.label ? [plain(': '), x] : [])]
  }
  return [actor, plain(' '), ...sentence(x, entry.details)]
}

export const sentenceText = (parts: SentencePart[]) => parts.map((item) => item.text).join('')

/** Shown beside a sentence in the list; a change that succeeded says nothing. */
export const outcomeBadge = (entry: AuditEntry) => entry.outcome === 'failed' ? 'Failed' : entry.outcome === 'started' ? 'Result unknown' : null

export function outcomeSentence(entry: AuditEntry) {
  const github = githubRequests.has(entry.action)
  if (entry.outcome === 'failed') return github ? 'Failed. GitHub did not make this change.' : 'Failed.'
  if (entry.outcome === 'started') {
    if (!github) return 'Result unknown.'
    return `Result unknown. Zentra asked GitHub but has no record of the answer. Check the ${entry.action === 'scanner.setup_pr_opened' ? 'repository' : 'pull request'}.`
  }
  return 'Succeeded'
}

export function doneBy(entry: AuditEntry) {
  if (removedByGitHub(entry) && entry.actor.kind === 'user') return `GitHub removed the access. Zentra noticed it during an action by ${personName(entry.actor.name)}.`
  if (entry.actor.kind === 'webhook') return 'GitHub, automatically. No person in Zentra did this.'
  if (entry.actor.kind === 'system') return 'Zentra, automatically. No person did this.'
  if (entry.actor.kind === 'unknown') return 'Unknown. Zentra saw the change but could not tell who made it.'
  return actorName(entry)
}

/** The role the person held at the time, when the server stored it. */
export const actorRole = (entry: AuditEntry) => actingKind(entry) === 'user' ? role(entry.actor.role) : null

type Field = [key: string, label: string, format: (value: unknown, total?: unknown) => string | null]

// A policy's version is a number; the scanner's is a name such as 1.4.0.
const version: Field = ['version', 'Version', (value) => count(value) ?? text(value)]
const severity: Field = ['severity', 'Severity', word]
const expires: Field = ['expires_at', 'Expires', day]
const onOff = yesNo('On', 'Off')
const listOf = (one: (item: unknown) => string | null) => (value: unknown, total?: unknown) => list(value, one, total)
/** Stored field names are the server's; a colour is spelled as the labels page spells it. */
const fieldName = (value: unknown) => value === 'color' ? 'Colour' : word(value)
const changedFields: Field = ['changed_fields', 'Changed', listOf(fieldName)]
/** What the API keys page calls a key with this access. */
const keyType = (value: unknown) => { const scope = text(value); return scope === null ? null : findApiKeyType([scope as ApiKeyScope])?.label ?? scope }

const reviewFields: Field[] = [['assignee', 'Reviewer', text], ['decision', 'Decision', word], severity, ['risk_keys', 'Risk types', listOf(riskKey)], ['self_approval', 'Own pull request', yesNo('Yes', 'No')], ['reason_changed', 'Written reason', yesNo('Changed', 'Unchanged')]]
const scannerFields: Field[] = [
  ['pr_number', 'Pull request', (value) => number(value) === null ? null : `#${number(value)}`], ['mode', 'Mode', mode], version,
  ['workflow_path', 'Workflow file', text], ['check_name', 'Check name', text], ['artifact_name', 'Result file', text],
]
/** The stored fields of each kind of action, by the part of the action before the dot. */
const fields = new Map<string, Field[]>([
  ['policy', [
    changedFields, ['name', 'Name', text], ['status', 'Status', word], severity,
    ['labels', 'Labels', listOf(text)], ['effective_from', 'Effective from', day], ['effective_until', 'Effective until', day],
    version, ['self_approved', 'Own change', yesNo('Yes', 'No')], ['has_note', 'Note', yesNo('Written', 'None')],
  ]],
  ['label', [changedFields, ['name', 'Name', text], ['color', 'Colour', word], ['into', 'Merged into', text], ['policy_count', 'Policies changed', count], ['added', 'Policies added', count], ['removed', 'Policies removed', count]]],
  ['member', [['name', 'Name', text], ['role', 'Role', role], ['status', 'Status', word], ['owner', 'Owner', text], ['account_id', 'Account ID', text]]],
  ['join_code', [expires]],
  ['api_key', [['scopes', 'Key type', listOf(keyType)], expires]],
  ['github', [['account', 'Account', text], ['approved_by', 'Approved by', text], ['reason', 'Why', githubReason]]],
  ['scanner', scannerFields],
  ['pull_request', [['method', 'Method', method]]],
  ['review', reviewFields],
  ['training', [['format', 'Format', (value) => { const found = format(value); return found === null ? null : found.charAt(0).toUpperCase() + found.slice(1) }], ['count', 'Samples', count], ['days', 'File text kept', days]]],
  ['repository', [['review_count', 'Reviews deleted', count]]],
  ['workspace', [['name', 'Name', text], ['returned_to_draft', 'Moved back to draft', (value) => number(value) === null ? null : plural(number(value)!, 'policy', 'policies')]]],
  ['audit', [['rows', 'Entries', count]]],
])

const exportSelectionLabels = new Map([['all', 'All policies'], ['picked', 'Filtered or selected']])
const exportSelection = (value: unknown) => { const found = text(value); return found === null ? null : exportSelectionLabels.get(found) ?? words(found) }
const positiveCount = (value: unknown) => { const found = number(value); return found !== null && found > 0 ? found.toLocaleString('en-US') : null }

/** Fields that belong only to one action, rather than its whole category. */
const actionFields = new Map<string, Field[]>([
  ['policy.exported', [
    ['count', 'Exported', count],
    ['total', 'Total in workspace', count],
    ['selection', 'Which policies', exportSelection],
    ['missing', 'Deleted meanwhile', positiveCount],
  ]],
  ['policy.read_confirmation_turned_on', [['read_confirmation_version', 'Version', count]]],
  ['policy.read_confirmation_turned_off', [['read_confirmation_version', 'Version', count]]],
])

/** On/off fields whose words depend on the action. */
const switches = new Map<string, Field>([
  ['policy.read_confirmation_turned_on', ['read_confirmation_required', 'Read confirmation', onOff]],
  ['policy.read_confirmation_turned_off', ['read_confirmation_required', 'Read confirmation', onOff]],
  ['scanner.trust_changed', ['enabled', 'Trust only the main-branch workflow', onOff]],
  ['workspace.review_setting_changed', ['enabled', 'Policy approval', onOff]],
  ['workspace.self_approval_changed', ['enabled', 'Deciding on own pull requests', yesNo('Allowed', 'Not allowed')]],
])

/** An entry that GitHub caused may say which delivery it came with, whatever was changed. */
const delivery: Field = ['delivery_id', 'GitHub delivery', text]

const isEmpty = (value: unknown) => value === null || value === '' || (Array.isArray(value) && value.length === 0)

/** The fields of an open entry, leaving out every empty one. A value that was removed or first set reads "None" on that side. */
export function detailRows(entry: AuditEntry): DetailRow[] {
  const toggle = switches.get(entry.action)
  const specific = actionFields.get(entry.action)
  const known = [...(toggle ? [toggle] : []), ...(specific ?? fields.get(entry.action.split('.')[0]) ?? []), delivery]
  // A scanner setting that is not set is not missing: the scanner's own value applies.
  const unset = entry.action === 'scanner.settings_changed' ? 'Default' : 'None'
  return known.flatMap(([key, label, one]): DetailRow[] => {
    const old = one(before(entry.details, key), before(entry.details, `${key}_total`))
    const next = one(after(entry.details, key), after(entry.details, `${key}_total`))
    // Without this a cleared date would read like a date that is set.
    const changed = key in part(entry.details, 'before') && key in part(entry.details, 'after')
    if (changed && next === null && old !== null && isEmpty(after(entry.details, key))) return [{ label, before: old, after: unset }]
    if (changed && old === null && next !== null && isEmpty(before(entry.details, key))) return [{ label, before: unset, after: next }]
    if (old !== null && next !== null && old !== next) return [{ label, before: old, after: next }]
    const value = next ?? old
    return value === null ? [] : [{ label, value }]
  })
}

/** What else a change did, when that matters more than the field it moved. */
export const effectNote = (entry: AuditEntry) =>
  entry.action === 'policy.submitted' && entry.outcome === 'succeeded' && before(entry.details, 'status') === 'active' && after(entry.details, 'status') !== 'active'
    ? 'Submitting it took this policy out of force.'
    : null

const leftOut: [actions: RegExp, note: string][] = [
  [/^review\.(decided|decision_edited)$/, 'The written reason and the scanned text are in the review, not in the log.'],
  [/^api_key\./, 'The key itself is not in the log.'],
  [/^join_code\./, 'The code itself is not in the log.'],
  [/^policy\.(created|edited)$/, 'The policy text is not in the log.'],
  [/^policy\.(submitted|approved|rejected)$/, 'Notes on the policy are not in the log.'],
  [/^policy\.exported$/, 'The policy text and approval notes are in the file, not in the log.'],
  [/^member\.invite/, 'Email addresses are not in the log.'],
  [/^training\.sample_/, 'The file text is not in the log.'],
  [/^risk_type\.added$/, 'The definition of the risk type is not in the log.'],
]
/** One sentence when something sensitive was involved. */
export const leftOutNote = (entry: AuditEntry) => leftOut.find(([actions]) => actions.test(entry.action))?.[1] ?? null

const aboutNouns = new Map([
  ['policy', 'this policy'], ['label', 'this label'], ['scanner', 'this repository'],
  ['repository', 'this repository'], ['api_key', 'this key'], ['pull_request', 'this pull request'], ['review', 'this pull request'],
  ['risk_type', 'this risk type'],
])
/** A GitHub entry is about a repository, the connected account, or the App itself. */
const githubNoun = (action: string) => {
  if (action.startsWith('github.repository_')) return 'this repository'
  return action === 'github.app_created' ? 'this GitHub App' : 'this GitHub account'
}
/** The link that searches for this entry's thing; null when the search could not find it by name. */
export function aboutLink(entry: AuditEntry) {
  if (entry.action === 'policy.exported') return null
  const name = entry.target.label.trim()
  if (name.length < 2) return null
  const family = entry.action.split('.')[0]
  const noun = family === 'member' ? name : family === 'github' ? githubNoun(entry.action) : aboutNouns.get(family)
  return noun ? { label: `All entries about ${noun}`, q: name.slice(0, 100) } : null
}
