import type { Policy, PolicyActivity, PolicyActivityType, PolicyApprovalAction, PolicyBulkRequest, PolicyBulkResult, PolicyExportFile, PolicyExportRequest, PolicyInput, PolicyReadConfirmationSettingResult, PolicyReadConfirmationsReport, PolicyReadConfirmResult, PolicyReaderEntry, PolicyReadRemindResult, PolicyRepository, PolicyStatus, PolicyVersion } from './types'
import { POLICY_BULK_FORBIDDEN_MESSAGE, validateBulkInput } from './bulk'
import {
  buildExportBody,
  exportEndMarker,
  formatPolicyExportFilename,
  POLICY_EXPORT_FORBIDDEN_MESSAGE,
  POLICY_EXPORT_INCOMPLETE_MESSAGE,
  POLICY_EXPORT_MAX_HISTORY,
  POLICY_EXPORT_MAX_POLICIES,
  POLICY_EXPORT_OFFLINE_MESSAGE,
  verifyExportComplete,
} from './export'
import { policySeverity } from './severity'
import { addMockHistory, labelChangeNote, readMockHistory } from './mock-history'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { mockLibraryLabelNames } from '@/libs/labels/mock'
import { simulateMockLoading } from '@/libs/mock-delay'
import { getMockWorkspaceAccess, getMockWorkspaceId, mockWorkspaceMemberService } from '@/libs/workspaces/mock'

const conflictMessage = 'This policy changed while you were working on it. Refresh to see the latest version.'

const storageKey = 'policy-desk.policies.v2'
const activityStorageKey = 'policy-desk.activity.v1'
const versionsStorageKey = 'policy-desk.policy-versions.v1'
const readConfirmationsStorageKey = 'policy-desk.policy-read-confirmations.v1'
const readRemindersStorageKey = 'policy-desk.policy-read-reminders.v1'
const READ_REMIND_COOLDOWN_MS = 24 * 60 * 60 * 1000
const REMINDED_TODAY_MESSAGE = 'Reminded today. You can remind them again tomorrow.'
type MockReadConfirmation = { workspaceId: string; policyId: string; userId: string; policyVersion: number; confirmedAt: string }
const demoUser = { id: 'mock-demo-user', name: 'Alex Morgan' }
const approvedStatuses: PolicyStatus[] = ['active', 'inactive']
const policyStatuses: PolicyStatus[] = ['draft', 'pending', 'active', 'inactive', 'rejected']
const samplePolicies: Policy[] = [
  {
    id: 'sample-secure-review', workspaceId: getMockWorkspaceId(demoUser.id), name: 'Secure code review', description: 'Review changes for common security risks before they are merged.',
    labels: ['Engineering', 'Security'], severity: 'high', status: 'active',
    effectiveFrom: null, effectiveUntil: null, ownerId: demoUser.id, createdBy: demoUser.name,
    createdAt: daysAgo(12), updatedAt: daysAgo(1), version: 1, submittedBy: null, submittedAt: null,
  },
  {
    id: 'sample-accessibility', workspaceId: getMockWorkspaceId(demoUser.id), name: 'Accessible product design', description: 'Make core user journeys understandable and usable for everyone.',
    labels: ['Product'], severity: 'medium', status: 'active',
    effectiveFrom: sampleDateOffset(-2), effectiveUntil: sampleDateOffset(7), ownerId: demoUser.id, createdBy: 'Priya Shah',
    createdAt: daysAgo(6), updatedAt: daysAgo(3), version: 1, submittedBy: null, submittedAt: null,
  },
  {
    id: 'sample-incident', workspaceId: getMockWorkspaceId(demoUser.id), name: 'Incident response basics', description: 'Give teams a consistent process for handling and learning from incidents.',
    labels: ['Operations', 'Security'], severity: 'low', status: 'draft',
    effectiveFrom: sampleDateOffset(3), effectiveUntil: sampleDateOffset(8), ownerId: demoUser.id, createdBy: 'Alex Morgan',
    createdAt: daysAgo(4), updatedAt: daysAgo(4), version: 1, submittedBy: null, submittedAt: null,
  },
]

/** Lets a test count requests; kept in this tab's sessionStorage only. */
function countMockCall(name: string) {
  try { const key = `mock-calls:${name}`; window.sessionStorage.setItem(key, String(Number(window.sessionStorage.getItem(key)) + 1)) } catch { /* counting is optional */ }
}

/** Mirrors the server: a label exists while it is in the library or on any policy. */
function requireExistingLabels(policies: Policy[], workspaceId: string, labels: string[]) {
  const known = new Set([...mockLibraryLabelNames(workspaceId), ...policies.filter((policy) => policy.workspaceId === workspaceId).flatMap((policy) => policy.labels)].map((label) => label.toLocaleLowerCase()))
  const gone = labels.find((label) => !known.has(label.toLocaleLowerCase()))
  if (gone) throw new ApiError(`The label “${gone}” was changed while you were editing. Check the labels, then save again.`, HttpStatus.Conflict, { reason: 'label_changed' })
}

/** Mirrors the server: only the labels added or removed since `base` are applied to the current ones. */
function applyLabelChanges(policies: Policy[], existing: Policy, base: string[], sent: string[]) {
  const keys = (labels: string[]) => new Set(labels.map((label) => label.toLocaleLowerCase()))
  const baseKeys = keys(base)
  const sentKeys = keys(sent)
  const removed = base.filter((label) => !sentKeys.has(label.toLocaleLowerCase()))
  const added = sent.filter((label) => !baseKeys.has(label.toLocaleLowerCase()))
  requireExistingLabels(policies, existing.workspaceId, [...removed, ...added])
  const removedKeys = keys(removed)
  const kept = existing.labels.filter((label) => !removedKeys.has(label.toLocaleLowerCase()))
  const keptKeys = keys(kept)
  return [...kept, ...added.filter((label) => !keptKeys.has(label.toLocaleLowerCase()))]
}

export const mockPolicyRepository: PolicyRepository = {
  async list(workspaceId) {
    countMockCall('policies')
    await simulateMockLoading('policies')
    try {
      // Lets a test see the load-error state; read from this tab's sessionStorage only.
      if (window.sessionStorage.getItem('mock-fail:policies')) {
        countMockCall('policies-failed')
        throw new Error('The server didn’t respond. Check your connection and try again.')
      }
      const access = getMockWorkspaceAccess(workspaceId)
      if (!access.user || !access.role) throw new Error('You are not an active member of this workspace.')
      // Data saved before review became optional may still be waiting for review.
      if (!isReviewEnabled(workspaceId)) returnMockPoliciesToDraft(workspaceId, { id: '', name: 'Zentra' }, 'Policy review is now optional and is off for this workspace.')
      const userId = access.user.id
      const mine = readMockConfirmations().filter((row) => row.workspaceId === workspaceId && row.userId === userId)
      return readLocalPolicies()
        .filter((policy) => policy.workspaceId === workspaceId)
        .map((policy) => attachMockReadState(policy, mine))
    } finally {
      // Lets a test wait until a list request has finished answering, not only started.
      countMockCall('policies-done')
    }
  },
  async create({ pickedLabels = [], ...input }: PolicyInput) {
    // Lets a test see a slow or failed save; read from this tab's sessionStorage only.
    if (window.sessionStorage.getItem('mock-delay:policy-create')) await simulateMockLoading('policy-create')
    if (window.sessionStorage.getItem('mock-fail:policy-create')) throw new TypeError('Failed to fetch')
    requireExistingLabels(readLocalPolicies(), input.workspaceId, pickedLabels)
    const now = new Date().toISOString()
    const status = input.status === 'draft' ? 'draft' : isReviewEnabled(input.workspaceId) ? 'pending' : 'active'
    const pending = status === 'pending'
    const policy: Policy = { ...input, severity: policySeverity(input), status, id: crypto.randomUUID(), createdAt: now, updatedAt: now, version: 1, submittedBy: pending ? input.ownerId : null, submittedAt: pending ? now : null }
    writeLocalPolicies([policy, ...readLocalPolicies()])
    recordVersionSnapshot(policy, { id: input.ownerId, name: input.createdBy }, policy.createdAt)
    recordActivityRow(policy, 'added')
    for (const type of activityEntriesFor(policy, input.localDate)) recordActivityRow(policy, type)
    if (pending) recordEvent(policy, 'submitted')
    if (status === 'active') recordEvent(policy, 'published')
    return policy
  },
  async update(id, input) {
    const current = readLocalPolicies()
    const existing = findPolicy(current, id, input.workspaceId)
    if (existing.version !== input.expectedVersion) throw new ApiError(conflictMessage, HttpStatus.Conflict)
    const severity = input.severity ?? policySeverity(existing)
    const labels = input.baseLabels ? applyLabelChanges(current, existing, input.baseLabels, input.labels) : input.labels
    const contentChanged = materialKey(existing) !== materialKey({ ...input, severity })
    const readTextChanged = existing.name !== input.name || existing.description !== input.description
    const labelsChanged = JSON.stringify([...existing.labels].sort()) !== JSON.stringify([...labels].sort())
    const wasApproved = approvedStatuses.includes(existing.status)
    if (wasApproved && !contentChanged) {
      // Nothing reviewed has changed, so the existing approval still stands.
      if (!labelsChanged) return existing
      if (input.status !== 'draft') {
        const relabelled: Policy = { ...existing, labels, updatedAt: new Date().toISOString() }
        writeLocalPolicies(current.map((item) => item.id === id ? relabelled : item))
        recordEvent(relabelled, 'labels_changed', labelChangeNote(existing.labels, labels))
        return relabelled
      }
    }
    // In any other save a label change is an edit like the rest.
    const material = contentChanged || labelsChanged
    const reviewEnabled = isReviewEnabled(input.workspaceId)
    // Without review an edit never turns a policy on or off; only admins do that.
    if (!reviewEnabled && wasApproved && input.status === 'draft') throw new Error('Policy review is off, so a published policy can’t go back to draft. Save your changes, or ask an admin to turn the policy off.')
    const status: PolicyStatus = reviewEnabled ? (input.status === 'draft' ? 'draft' : 'pending') : wasApproved ? existing.status : input.status === 'draft' ? 'draft' : 'active'
    const now = new Date().toISOString()
    const isNewSubmission = status === 'pending' && (existing.status !== 'pending' || material)
    const nextVersion = material ? existing.version + 1 : existing.version
    const policy: Policy = {
      ...existing, name: input.name, description: input.description, labels, severity, effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil,
      status, version: nextVersion, updatedAt: now,
      readConfirmationVersion: readTextChanged ? nextVersion : (existing.readConfirmationVersion ?? existing.version),
      submittedBy: isNewSubmission ? input.ownerId : status === 'draft' ? null : existing.submittedBy,
      submittedAt: isNewSubmission ? now : status === 'draft' ? null : existing.submittedAt,
    }
    writeLocalPolicies(current.map((item) => item.id === id ? policy : item))
    if (material) recordVersionSnapshot(policy, { id: currentUser().id, name: currentUser().name }, now)
    else syncCurrentVersionStatus(policy)
    for (const type of activityEntriesFor(policy, input.localDate)) recordActivityRow(policy, type)
    if (reviewEnabled && material && wasApproved) recordEvent(policy, 'reopened', 'Edited after approval; the policy no longer applies until it is approved again.')
    if (isNewSubmission) recordEvent(policy, 'submitted')
    if (!reviewEnabled && status !== 'draft') recordEvent(policy, 'published')
    return policy
  },
  async delete(id, workspaceId) {
    const existing = findPolicy(readLocalPolicies(), id, workspaceId)
    writeLocalPolicies(readLocalPolicies().filter((policy) => policy.id !== id || policy.workspaceId !== workspaceId))
    writeVersions(readVersions().filter((version) => version.policyId !== id || version.workspaceId !== workspaceId))
    recordActivityRow(existing, 'removed')
  },
  async setStatus(id, status, workspaceId, localDate) {
    countMockCall('policy-status')
    await simulateMockLoading('policy-status')
    maybeFailStatusMock()
    requireAdmin(workspaceId)
    const existing = findPolicy(readLocalPolicies(), id, workspaceId)
    if (!approvedStatuses.includes(existing.status)) throw new ApiError('Only approved policies can be turned on or off.', 409)
    if (existing.status === status) return existing
    const updated = transition(existing, { status })
    for (const type of activityEntriesFor(updated, localDate)) recordActivityRow(updated, type)
    recordEvent(updated, status === 'active' ? 'reactivated' : 'deactivated')
    // Lets mock tests verify the cache merge when the real API omits creator metadata.
    if (shouldStripCreatorFromStatusMock()) {
      const partial = { ...updated }
      delete partial.createdByName
      delete partial.createdByRole
      delete partial.createdByAvatarUrl
      return partial
    }
    return updated
  },
  async publish(id, workspaceId, localDate) {
    if (isReviewEnabled(workspaceId)) throw new Error('Policy review is on for this workspace. Submit the policy for approval instead.')
    const existing = findPolicy(readLocalPolicies(), id, workspaceId)
    if (existing.status !== 'draft') throw new Error('Only draft policies can be published.')
    const updated = transition(existing, { status: 'active' })
    for (const type of activityEntriesFor(updated, localDate)) recordActivityRow(updated, type)
    recordEvent(updated, 'published')
    return updated
  },
  async submit(id, workspaceId, note, expectedVersion) {
    requireReview(workspaceId)
    const existing = findPolicy(readLocalPolicies(), id, workspaceId)
    if (existing.status !== 'draft' && existing.status !== 'rejected') throw new Error('Only draft or rejected policies can be submitted for approval.')
    if (expectedVersion !== undefined && existing.version !== expectedVersion) throw new ApiError(conflictMessage, HttpStatus.Conflict)
    const updated = transition(existing, { status: 'pending', submittedBy: currentUser().id, submittedAt: new Date().toISOString() })
    recordEvent(updated, 'submitted', note)
    return updated
  },
  async approve(id, workspaceId, note, expectedVersion, localDate) {
    const access = requireAdmin(workspaceId)
    requireReview(workspaceId)
    const existing = findPolicy(readLocalPolicies(), id, workspaceId)
    if (existing.status !== 'pending') throw new Error('Only policies waiting for approval can be approved.')
    if (existing.version !== expectedVersion) throw new ApiError(conflictMessage, HttpStatus.Conflict)
    // Separation of duties: a different admin approves, unless the submitter is the only admin.
    const selfApproved = existing.submittedBy === access.user.id
    if (selfApproved && access.activeAdminCount > 1) throw new Error('Another admin must approve a policy you submitted.')
    const updated = transition(existing, { status: 'active' })
    for (const type of activityEntriesFor(updated, localDate)) recordActivityRow(updated, type)
    recordEvent(updated, 'approved', note, selfApproved)
    return updated
  },
  async reject(id, workspaceId, note, expectedVersion) {
    requireAdmin(workspaceId)
    requireReview(workspaceId)
    const reason = note.trim()
    if (!reason) throw new Error('Explain why the policy is rejected so the author can fix it.')
    const existing = findPolicy(readLocalPolicies(), id, workspaceId)
    if (existing.status !== 'pending') throw new Error('Only policies waiting for approval can be rejected.')
    if (existing.version !== expectedVersion) throw new ApiError(conflictMessage, HttpStatus.Conflict)
    const updated = transition(existing, { status: 'rejected' })
    recordEvent(updated, 'rejected', reason)
    return updated
  },
  async listHistory(id, workspaceId) { countMockCall('policy-history'); await simulateMockLoading('policy-history'); return readMockHistory().filter((event) => event.policyId === id && event.workspaceId === workspaceId) },
  async listActivity(workspaceId) { return readActivity().filter((activity) => activity.workspaceId === workspaceId) },
  async listVersions(id, workspaceId) {
    return fetchMockVersions(id, workspaceId)
  },
  async getVersion(id, version, workspaceId) {
    const versions = await fetchMockVersions(id, workspaceId)
    const found = versions.find((item) => item.version === version)
    if (!found) throw new ApiError('This policy version could not be found. Refresh the page and try again.', HttpStatus.NotFound)
    return found
  },
  async export(workspaceId: string, input: PolicyExportRequest, signal?: AbortSignal): Promise<PolicyExportFile> {
    countMockCall('policy-export')
    const body = buildExportBody(input)
    try {
      window.sessionStorage.setItem('mock-last:policy-export', JSON.stringify({ workspaceId, ...body }))
    } catch { /* test inspection is optional */ }
    await simulateMockLoading('policy-export')
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    maybeFailExportMock()
    const wait = readSessionNumber('mock-export-rate-limit')
    if (wait) throw new ApiError('Too many exports. Try again later.', 429, { retryAfterSeconds: wait })
    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || (access.role !== 'owner' && access.role !== 'security_admin')) {
      throw new ApiError(POLICY_EXPORT_FORBIDDEN_MESSAGE, 403)
    }
    const all = readLocalPolicies().filter((policy) => policy.workspaceId === workspaceId)
    const wanted = body.policyIds ? new Set(body.policyIds) : null
    const chosen = all
      .filter((policy) => !wanted || wanted.has(policy.id))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
    if (chosen.length > POLICY_EXPORT_MAX_POLICIES) {
      throw new ApiError(
        `${chosen.length} policies match. One file holds up to ${POLICY_EXPORT_MAX_POLICIES}. Add a filter, or select the policies you need.`,
        413,
      )
    }
    if (chosen.length === 0) {
      throw new ApiError(
        wanted ? 'These policies are no longer in this workspace. Reload the list.' : 'There are no policies to export.',
        404,
      )
    }
    const extraMissing = readSessionNumber('mock-export-missing') ?? 0
    const missing = (wanted ? Math.max(0, wanted.size - chosen.length) : 0) + extraMissing
    const today = body.localDate ?? new Date().toISOString().slice(0, 10)
    const workspaceName = access.workspaceName
    const markdown = buildMockExportMarkdown({ workspaceName, exporterName: access.user.name, role: access.role, total: all.length, policies: chosen, today })
    const cutShort = (() => { try { return Boolean(window.sessionStorage.getItem('mock-export-cut-short')) } catch { return false } })()
    const payload = cutShort ? markdown.slice(0, Math.max(10, markdown.length - 12)) : markdown
    if (!verifyExportComplete(payload, chosen.length)) {
      throw new ApiError(POLICY_EXPORT_INCOMPLETE_MESSAGE, 409, { reason: 'incomplete' })
    }
    return {
      blob: new Blob([payload], { type: 'text/markdown; charset=utf-8' }),
      filename: formatPolicyExportFilename(workspaceName, today),
      count: chosen.length,
      missing,
    }
  },
  async confirmRead(id: string, workspaceId: string, expectedVersion: number): Promise<PolicyReadConfirmResult> {
    countMockCall('policy-read-confirm')
    if (window.sessionStorage.getItem('mock-delay:policy-read-confirm')) {
      await simulateMockLoading('policy-read-confirm')
    }
    maybeFailReadConfirmMock()
    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || !access.role) {
      throw new ApiError('You are not an active member of this workspace.', HttpStatus.Forbidden)
    }
    const existing = readLocalPolicies().find((item) => item.id === id && item.workspaceId === workspaceId)
    if (!existing) {
      throw new ApiError('This policy could not be found. Refresh the page and try again.', HttpStatus.NotFound)
    }
    if (!existing.readConfirmationRequired) {
      throw new ApiError('This policy does not ask people to confirm reading it.', HttpStatus.Conflict, {
        reason: 'not_required',
        body: { reason: 'not_required', message: 'This policy does not ask people to confirm reading it.' },
      })
    }
    if (existing.status !== 'active') {
      throw new ApiError("This policy is off. You don't need to confirm.", HttpStatus.Conflict, {
        reason: 'not_active',
        body: { reason: 'not_active', message: "This policy is off. You don't need to confirm." },
      })
    }
    const currentVersion = existing.readConfirmationVersion ?? existing.version
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw new ApiError('Policy version must be at least 1.', 422)
    }
    if (expectedVersion !== currentVersion) {
      throw new ApiError(
        'This policy changed while you were reading it. Read the latest version, then confirm.',
        HttpStatus.Conflict,
        {
          reason: 'version_changed',
          body: {
            reason: 'version_changed',
            currentVersion,
            message: 'This policy changed while you were reading it. Read the latest version, then confirm.',
          },
        },
      )
    }
    const all = readMockConfirmations()
    const found = all.find(
      (row) => row.workspaceId === workspaceId && row.policyId === id && row.userId === access.user!.id && row.policyVersion === currentVersion,
    )
    if (found) {
      return { policyId: id, workspaceId, policyVersion: currentVersion, confirmedAt: found.confirmedAt, alreadyConfirmed: true }
    }
    const confirmedAt = new Date().toISOString()
    writeMockConfirmations([...all, { workspaceId, policyId: id, userId: access.user.id, policyVersion: currentVersion, confirmedAt }])
    return { policyId: id, workspaceId, policyVersion: currentVersion, confirmedAt, alreadyConfirmed: false }
  },
  async setReadConfirmation(id: string, workspaceId: string, required: boolean): Promise<PolicyReadConfirmationSettingResult> {
    countMockCall('policy-read-setting')
    if (window.sessionStorage.getItem('mock-delay:policy-read-setting')) {
      await simulateMockLoading('policy-read-setting')
    }
    maybeFailReadSettingMock()
    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || (access.role !== 'owner' && access.role !== 'security_admin')) {
      throw new ApiError('Only a security admin or the owner can change read confirmation settings.', HttpStatus.Forbidden)
    }
    const stored = readLocalPolicies()
    const existing = stored.find((item) => item.id === id && item.workspaceId === workspaceId)
    if (!existing) {
      throw new ApiError('This policy could not be found. Refresh the page and try again.', HttpStatus.NotFound)
    }
    const currentVersion = existing.readConfirmationVersion ?? existing.version
    if (Boolean(existing.readConfirmationRequired) === required) {
      return { policyId: id, workspaceId, required, readConfirmationVersion: currentVersion }
    }
    // Mirrors enforce_policy_version_bump(): toggling this setting does not bump version or updatedAt.
    const updated: Policy = { ...existing, readConfirmationRequired: required }
    writeLocalPolicies(stored.map((item) => (item.id === id && item.workspaceId === workspaceId ? updated : item)))
    return { policyId: id, workspaceId, required, readConfirmationVersion: currentVersion }
  },
  async listReadConfirmations(id: string, workspaceId: string): Promise<PolicyReadConfirmationsReport> {
    countMockCall('policy-read-list')
    if (window.sessionStorage.getItem('mock-delay:policy-read-list')) {
      await simulateMockLoading('policy-read-list')
    }
    if (readSessionString('mock-fail:policy-read-list')) {
      throw new ApiError('We couldn’t load this list. Check your connection, then try again.', 500)
    }
    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || (access.role !== 'owner' && access.role !== 'security_admin')) {
      throw new ApiError('Only a security admin or the owner can see who has confirmed reading this policy.', HttpStatus.Forbidden)
    }
    const existing = readLocalPolicies().find((item) => item.id === id && item.workspaceId === workspaceId)
    if (!existing) {
      throw new ApiError('This policy could not be found. Refresh the page and try again.', HttpStatus.NotFound)
    }
    const currentVersion = existing.readConfirmationVersion ?? existing.version
    const { members } = await mockWorkspaceMemberService.listMembers(workspaceId)
    const activeMembers = members.filter((member): member is typeof member & { userId: string } => member.status === 'active' && Boolean(member.userId))
    const confirmations = readMockConfirmations().filter((row) => row.workspaceId === workspaceId && row.policyId === id)
    const latestByUser = new Map<string, MockReadConfirmation>()
    for (const row of confirmations) {
      const prev = latestByUser.get(row.userId)
      if (!prev || row.policyVersion > prev.policyVersion) latestByUser.set(row.userId, row)
    }
    const confirmed: PolicyReaderEntry[] = []
    const pending: PolicyReaderEntry[] = []
    for (const member of activeMembers) {
      const latest = latestByUser.get(member.userId)
      const entry: PolicyReaderEntry = {
        userId: member.userId,
        displayName: member.name || 'Unknown member',
        role: member.role || 'reviewer',
        avatarUrl: member.avatarUrl ?? null,
        confirmedVersion: latest ? latest.policyVersion : null,
        confirmedAt: latest ? latest.confirmedAt : null,
      }
      if (entry.confirmedVersion === currentVersion) confirmed.push(entry)
      else pending.push(entry)
    }
    confirmed.sort((a, b) => (b.confirmedAt ?? '').localeCompare(a.confirmedAt ?? '') || a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId))
    pending.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId))
    return {
      policyId: existing.id,
      workspaceId: existing.workspaceId,
      required: Boolean(existing.readConfirmationRequired),
      status: existing.status,
      readConfirmationVersion: currentVersion,
      confirmedCount: confirmed.length,
      totalCount: confirmed.length + pending.length,
      confirmed,
      pending,
    }
  },
  async remindReadConfirmations(id: string, workspaceId: string): Promise<PolicyReadRemindResult> {
    countMockCall('policy-read-remind')
    if (window.sessionStorage.getItem('mock-delay:policy-read-remind')) {
      await simulateMockLoading('policy-read-remind')
    }
    const forcedFail = readSessionString('mock-fail:policy-read-remind')
    if (forcedFail === 'cooldown') {
      const nextRemindAt = new Date(Date.now() + READ_REMIND_COOLDOWN_MS).toISOString()
      throw new ApiError(REMINDED_TODAY_MESSAGE, HttpStatus.Conflict, {
        reason: 'cooldown',
        body: { reason: 'cooldown', nextRemindAt, message: REMINDED_TODAY_MESSAGE },
      })
    }
    if (forcedFail) {
      throw new ApiError('Couldn’t send the reminder. Try again.', forcedFail === 'offline' ? 0 : 503)
    }
    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || (access.role !== 'owner' && access.role !== 'security_admin')) {
      throw new ApiError('Only a security admin or the owner can remind people to read this policy.', HttpStatus.Forbidden)
    }
    const existing = readLocalPolicies().find((item) => item.id === id && item.workspaceId === workspaceId)
    if (!existing) {
      throw new ApiError('This policy could not be found. Refresh the page and try again.', HttpStatus.NotFound)
    }
    if (!existing.readConfirmationRequired) {
      throw new ApiError('This policy does not ask people to confirm reading it.', HttpStatus.Conflict, { reason: 'not_required' })
    }
    if (existing.status !== 'active') {
      throw new ApiError("This policy is off. You don't need to confirm.", HttpStatus.Conflict, { reason: 'not_active' })
    }
    const reminders = readMockReminders()
    const key = `${workspaceId}:${id}`
    const existingNext = reminders[key]
    if (existingNext && Date.parse(existingNext) > Date.now()) {
      throw new ApiError(REMINDED_TODAY_MESSAGE, HttpStatus.Conflict, {
        reason: 'cooldown',
        body: { reason: 'cooldown', nextRemindAt: existingNext, message: REMINDED_TODAY_MESSAGE },
      })
    }
    const currentVersion = existing.readConfirmationVersion ?? existing.version
    const { members } = await mockWorkspaceMemberService.listMembers(workspaceId)
    const activeMembers = members.filter((member): member is typeof member & { userId: string } => member.status === 'active' && Boolean(member.userId))
    const confirmedIds = new Set(
      readMockConfirmations()
        .filter((row) => row.workspaceId === workspaceId && row.policyId === id && row.policyVersion === currentVersion)
        .map((row) => row.userId),
    )
    const pendingCount = activeMembers.filter((member) => !confirmedIds.has(member.userId)).length
    if (pendingCount === 0) {
      return {
        policyId: id,
        workspaceId,
        readConfirmationVersion: currentVersion,
        remindedCount: 0,
        pendingCount: 0,
        nextRemindAt: existingNext && Date.parse(existingNext) > Date.now() ? existingNext : null,
      }
    }
    const nextRemindAt = new Date(Date.now() + READ_REMIND_COOLDOWN_MS).toISOString()
    reminders[key] = nextRemindAt
    writeMockReminders(reminders)
    return {
      policyId: id,
      workspaceId,
      readConfirmationVersion: currentVersion,
      remindedCount: pendingCount,
      pendingCount,
      nextRemindAt,
    }
  },
  async bulkChange(workspaceId: string, input: PolicyBulkRequest): Promise<PolicyBulkResult[]> {
    countMockCall('policy-bulk')
    validateBulkInput(input)
    try {
      window.sessionStorage.setItem('mock-last:policy-bulk', JSON.stringify({ workspaceId, ...input }))
    } catch { /* test inspection is optional */ }
    await simulateMockLoading('policy-bulk')
    const forcedFail = readSessionString('mock-fail:policy-bulk')
    const applyBeforeFail = Boolean(readSessionString('mock-bulk-apply-before-fail'))
    if (forcedFail === '403') throw new ApiError(POLICY_BULK_FORBIDDEN_MESSAGE, 403)
    if (forcedFail === '422') throw new ApiError('Some policies could not be checked.', 422)
    if (forcedFail && !applyBeforeFail) {
      if (forcedFail === 'offline') throw new ApiError('Could not reach Zentra. Check your connection and try again.', 0)
      throw new ApiError('The server is not responding. Try again in a moment.', 500)
    }

    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || (access.role !== 'owner' && access.role !== 'security_admin')) {
      throw new ApiError(POLICY_BULK_FORBIDDEN_MESSAGE, 403)
    }

    const overrides = readMockBulkOverrides()
    const target = input.action === 'activate' ? 'active' : input.action === 'deactivate' ? 'inactive' : null
    const localDate = input.localDate ?? new Date().toISOString().slice(0, 10)
    const results: PolicyBulkResult[] = []
    let stored = readLocalPolicies()
    let versions = readVersions()
    let mutated = false
    let versionsMutated = false

    for (const item of input.items) {
      const override = overrides[item.id]
      if (override && override !== 'changed') {
        if (override === 'not_found') {
          stored = stored.filter((policy) => policy.id !== item.id || policy.workspaceId !== workspaceId)
          mutated = true
        }
        results.push({ id: item.id, result: override })
        continue
      }
      const existing = stored.find((policy) => policy.id === item.id && policy.workspaceId === workspaceId)
      if (!existing) {
        results.push({ id: item.id, result: 'not_found' })
        continue
      }
      if (item.updatedAt !== undefined && Date.parse(existing.updatedAt) !== Date.parse(item.updatedAt)) {
        results.push({ id: item.id, result: 'changed_since_read' })
        continue
      }
      if (target !== null) {
        if (!approvedStatuses.includes(existing.status)) {
          results.push({ id: item.id, result: 'not_approved' })
          continue
        }
        if (existing.status === target) {
          results.push({ id: item.id, result: 'unchanged' })
          continue
        }
        const now = new Date().toISOString()
        const updated: Policy = { ...existing, status: target, updatedAt: now }
        stored = stored.map((policy) => (policy.id === existing.id ? updated : policy))
        mutated = true
        for (const type of activityEntriesFor(updated, localDate)) recordActivityRow(updated, type)
        recordEvent(updated, target === 'active' ? 'reactivated' : 'deactivated')
        results.push({ id: item.id, result: 'changed' })
      } else {
        stored = stored.filter((policy) => policy.id !== existing.id || policy.workspaceId !== workspaceId)
        versions = versions.filter((version) => version.policyId !== existing.id || version.workspaceId !== workspaceId)
        mutated = true
        versionsMutated = true
        recordActivityRow(existing, 'removed')
        results.push({ id: item.id, result: 'changed' })
      }
    }

    if (mutated) writeLocalPolicies(stored)
    if (versionsMutated) writeVersions(versions)
    if (forcedFail) {
      if (forcedFail === 'offline') throw new ApiError('Could not reach Zentra. Check your connection and try again.', 0)
      throw new ApiError('The server is not responding. Try again in a moment.', 500)
    }
    return results
  },
}

async function fetchMockVersions(id: string, workspaceId: string): Promise<PolicyVersion[]> {
  countMockCall('policy-versions')
  await simulateMockLoading('policy-versions')
  // Lets a test see the load-error state; read from this tab's sessionStorage only.
  if (window.sessionStorage.getItem('mock-fail:policy-versions')) throw new Error('The server didn’t respond. Check your connection and try again.')
  const access = getMockWorkspaceAccess(workspaceId)
  if (!access.user || !access.role) throw new Error('You are not an active member of this workspace.')
  const policy = findPolicy(readLocalPolicies(), id, workspaceId)
  return ensureVersionsForPolicy(policy).sort((a, b) => b.version - a.version)
}

export function countMockUnapprovedPolicies(workspaceId: string) {
  const policies = readLocalPolicies().filter((policy) => policy.workspaceId === workspaceId)
  return { pendingCount: policies.filter((policy) => policy.status === 'pending').length, rejectedCount: policies.filter((policy) => policy.status === 'rejected').length }
}

/** Unapproved content never goes live on its own: it returns to draft when review is off. */
export function returnMockPoliciesToDraft(workspaceId: string, actor: { id: string; name: string }, note: string) {
  const affected = readLocalPolicies().filter((policy) => policy.workspaceId === workspaceId && (policy.status === 'pending' || policy.status === 'rejected'))
  for (const policy of affected) recordEvent(transition(policy, { status: 'draft', submittedBy: null, submittedAt: null }), 'returned_to_draft', note, false, actor)
  return affected.length
}
function isReviewEnabled(workspaceId: string) { return getMockWorkspaceAccess(workspaceId).policyReviewEnabled }
function activityEntriesFor(policy: Pick<Policy, 'status' | 'effectiveFrom'>, localDate: string): PolicyActivityType[] {
  // The mock decides "scheduled" exactly like the API does, by the acting user's local date.
  if (policy.status === 'draft') return ['draft']
  if (policy.status === 'active' && policy.effectiveFrom && policy.effectiveFrom > localDate) return ['scheduled']
  return []
}
function recordActivityRow(policy: Pick<Policy, 'id' | 'name' | 'workspaceId'>, type: PolicyActivityType) {
  const activity: PolicyActivity = { id: crypto.randomUUID(), workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type, occurredAt: new Date().toISOString() }
  try { window.localStorage.setItem(activityStorageKey, JSON.stringify([activity, ...readActivity()])) }
  catch { throw new Error('Your browser could not save policy activity.') }
}
function requireReview(workspaceId: string) {
  if (!isReviewEnabled(workspaceId)) throw new Error('Policy review is turned off for this workspace.')
}
function findPolicy(policies: Policy[], id: string, workspaceId: string) {
  const policy = policies.find((item) => item.id === id && item.workspaceId === workspaceId)
  if (!policy) throw new Error('This policy could not be found. Refresh the page and try again.')
  return policy
}
function shouldStripCreatorFromStatusMock() {
  try { return Boolean(window.sessionStorage.getItem('mock-partial:policy-status')) } catch { return false }
}

function maybeFailStatusMock() {
  let failure: string | null
  try { failure = window.sessionStorage.getItem('mock-fail:policy-status') } catch { return }
  if (!failure) return
  if (failure === 'offline') throw new ApiError('Could not reach Zentra. Check your connection and try again.', 0)
  if (failure === '403') throw new ApiError('You can’t change policies any more. Ask the workspace owner.', 403)
  if (failure === '404') throw new ApiError('This policy was deleted.', 404)
  if (failure === '409') throw new ApiError('Only approved policies can be turned on or off.', 409)
  throw new Error('The server is not responding. Try again in a moment.')
}

function readSessionString(key: string): string | null {
  try { return window.sessionStorage.getItem(key) } catch { return null }
}

function readMockBulkOverrides(): Partial<Record<string, PolicyBulkResult['result']>> {
  const raw = readSessionString('mock-bulk-results')
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Partial<Record<string, PolicyBulkResult['result']>>) : {}
  } catch { return {} }
}

function readSessionNumber(key: string): number | null {
  try {
    const raw = window.sessionStorage.getItem(key)
    const parsed = raw ? Number(raw) : NaN
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  } catch { return null }
}

function maybeFailExportMock() {
  let failure: string | null
  try { failure = window.sessionStorage.getItem('mock-fail:policy-export') } catch { return }
  if (!failure) return
  if (failure === 'offline') throw new ApiError(POLICY_EXPORT_OFFLINE_MESSAGE, 0)
  if (failure === '403') throw new ApiError(POLICY_EXPORT_FORBIDDEN_MESSAGE, 403)
  if (failure === '404') throw new ApiError('These policies are no longer in this workspace. Reload the list.', 404)
  if (failure === '413-policies') {
    throw new ApiError(`612 policies match. One file holds up to ${POLICY_EXPORT_MAX_POLICIES}. Add a filter, or select the policies you need.`, 413)
  }
  if (failure === '413-history') {
    throw new ApiError(`These policies have more than ${POLICY_EXPORT_MAX_HISTORY} history entries. Add a filter, or select fewer policies.`, 413)
  }
  throw new ApiError('The server is not responding. Try again in a moment.', 500)
}

function buildMockExportMarkdown({
  workspaceName,
  exporterName,
  role,
  total,
  policies,
  today,
}: {
  workspaceName: string
  exporterName: string
  role: string
  total: number
  policies: Policy[]
  today: string
}): string {
  const roleWord = role === 'owner' ? 'Owner' : 'Security admin'
  const countWord = policies.length === 1 ? '1 policy' : `${policies.length} policies`
  const contents = policies.length === total
    ? `${countWord}, every policy in this workspace`
    : `${policies.length} of ${total} policies in this workspace`
  const header = [
    `# Policies of ${workspaceName}`,
    '',
    `Exported by **${exporterName}** (${roleWord}, account mock-adm) on ${today} UTC  `,
    `Contents: ${contents}  `,
    'All times are in UTC.',
    '',
  ].join('\n')
  const sections = policies.map((policy, idx) => {
    const statusWord = policy.status === 'active'
      ? (policy.effectiveFrom && policy.effectiveFrom > today ? 'Starts' : policy.effectiveUntil && policy.effectiveUntil < today ? 'Ended' : 'On')
      : ({ draft: 'Draft', pending: 'Waiting', rejected: 'Sent back', inactive: 'Off' }[policy.status] ?? 'Unknown')
    const text = policy.description.trim() ? `\`\`\`text\n${policy.description}\n\`\`\`` : 'No text.'
    return [
      '---',
      '',
      `## ${idx + 1}. ${policy.name}`,
      '',
      `- Status: ${statusWord}`,
      `- Severity: ${policySeverity(policy).charAt(0).toUpperCase()}${policySeverity(policy).slice(1)}`,
      `- Version: ${policy.version}`,
      `- Author: **${policy.createdByName || policy.createdBy}**`,
      `- Labels: ${policy.labels.length ? policy.labels.join(', ') : 'None'}`,
      '',
      '### Text',
      '',
      text,
      '',
      '### Approval history',
      '',
      'Nothing recorded.',
      '',
    ].join('\n')
  })
  return header + sections.join('\n') + exportEndMarker(policies.length)
}

function transition(existing: Policy, changes: Partial<Policy>) {
  const updated: Policy = { ...existing, ...changes, updatedAt: new Date().toISOString() }
  writeLocalPolicies(readLocalPolicies().map((policy) => policy.id === existing.id ? updated : policy))
  syncCurrentVersionStatus(updated)
  return updated
}
function requireAdmin(workspaceId: string) {
  const access = getMockWorkspaceAccess(workspaceId)
  if (!access.user || !access.role) throw new Error('You are not an active member of this workspace.')
  if (access.role !== 'owner' && access.role !== 'security_admin') throw new Error('Only a security admin or the owner can approve, reject, or turn policies on and off.')
  return { ...access, user: access.user }
}
function currentUser() { return getMockWorkspaceAccess('').user ?? demoUser }
/** What an approval covers. Labels only sort the library, so they are not part of it. */
function materialKey(policy: Pick<Policy, 'name' | 'description' | 'severity' | 'effectiveFrom' | 'effectiveUntil'>) {
  return JSON.stringify([policy.name, policy.description, policySeverity(policy), policy.effectiveFrom || null, policy.effectiveUntil || null])
}

function recordEvent(policy: Policy, action: PolicyApprovalAction, note = '', selfApproved = false, actor: { id: string; name: string } = currentUser()) {
  addMockHistory({ workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, policyVersion: policy.version, action, actorId: actor.id, actorName: actor.name, note: note.trim(), selfApproved })
}

function ensureVersionsForPolicy(policy: Policy): PolicyVersion[] {
  const all = readVersions()
  const forPolicy = all.filter((version) => version.policyId === policy.id && version.workspaceId === policy.workspaceId)
  if (forPolicy.some((version) => version.version === policy.version)) return forPolicy
  const snapshot = snapshotOfPolicy(policy, policy.version, { id: policy.ownerId, name: policy.createdBy }, policy.createdAt)
  writeVersions([...all, snapshot])
  return [...forPolicy, snapshot]
}

function recordVersionSnapshot(policy: Policy, actor: { id: string; name: string }, createdAt: string) {
  const versions = readVersions().filter((version) => !(version.policyId === policy.id && version.workspaceId === policy.workspaceId && version.version === policy.version))
  writeVersions([...versions, snapshotOfPolicy(policy, policy.version, actor, createdAt)])
}

function syncCurrentVersionStatus(policy: Policy) {
  const versions = readVersions()
  const hasCurrent = versions.some((version) => version.policyId === policy.id && version.workspaceId === policy.workspaceId && version.version === policy.version)
  if (!hasCurrent) return
  writeVersions(versions.map((version) => version.policyId === policy.id && version.workspaceId === policy.workspaceId && version.version === policy.version ? { ...version, status: policy.status } : version))
}

function snapshotOfPolicy(policy: Policy, version: number, actor: { id: string | null; name: string }, createdAt: string | null): PolicyVersion {
  return {
    id: crypto.randomUUID(),
    workspaceId: policy.workspaceId,
    policyId: policy.id,
    version,
    name: policy.name,
    description: policy.description ?? '',
    labels: [...(policy.labels ?? [])],
    severity: policy.severity,
    effectiveFrom: policy.effectiveFrom ?? null,
    effectiveUntil: policy.effectiveUntil ?? null,
    status: policy.status,
    createdBy: actor.id,
    createdByName: actor.name.trim() || 'Unknown member',
    createdAt,
  }
}

function readVersions(): PolicyVersion[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(versionsStorageKey) ?? '[]')
    return Array.isArray(parsed) ? parsed as PolicyVersion[] : []
  } catch { return [] }
}

function writeVersions(versions: PolicyVersion[]) {
  try { window.localStorage.setItem(versionsStorageKey, JSON.stringify(versions)) }
  catch { throw new Error('Your browser could not save policy versions.') }
}

function readActivity(): PolicyActivity[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(activityStorageKey) ?? '[]')
    if (!Array.isArray(parsed)) return []
    const policies = readLocalPolicies()
    return (parsed as Partial<PolicyActivity>[]).map((activity) => ({ ...activity, workspaceId: activity.workspaceId ?? policies.find((policy) => policy.id === activity.policyId)?.workspaceId ?? getMockWorkspaceId(demoUser.id) })) as PolicyActivity[]
  } catch { return [] }
}

function readLocalPolicies(): Policy[] {
  try {
    const stored = window.localStorage.getItem(storageKey) ?? window.localStorage.getItem('policy-desk.policies.v1')
    if (!stored) { writeLocalPolicies(samplePolicies); return samplePolicies }
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed)) return samplePolicies
    return parsed.map((value) => normalizePolicy(value as Partial<Policy>))
  } catch { return samplePolicies }
}

function normalizePolicy(value: Partial<Policy>): Policy {
  const now = new Date().toISOString()
  const status = value.status && policyStatuses.includes(value.status) ? value.status : 'active'
  const sampleRange = getSampleRange(value.id)
  return {
    id: value.id ?? crypto.randomUUID(), workspaceId: value.workspaceId ?? getMockWorkspaceId(value.ownerId ?? demoUser.id), name: value.name ?? 'Untitled policy', description: value.description ?? '',
    labels: value.labels ?? [], severity: value.severity, status, effectiveFrom: value.effectiveFrom ?? sampleRange?.from ?? null, effectiveUntil: value.effectiveUntil ?? sampleRange?.until ?? null,
    ownerId: value.ownerId ?? demoUser.id, createdBy: value.createdBy ?? demoUser.name, createdByName: value.createdByName, createdByRole: value.createdByRole, createdByAvatarUrl: value.createdByAvatarUrl ?? null,
    createdAt: value.createdAt ?? now, updatedAt: value.updatedAt ?? now,
    version: value.version ?? 1, submittedBy: value.submittedBy ?? null, submittedAt: value.submittedAt ?? null,
    readConfirmationRequired: Boolean(value.readConfirmationRequired),
    readConfirmationVersion: typeof value.readConfirmationVersion === 'number' && value.readConfirmationVersion >= 1
      ? value.readConfirmationVersion
      : (value.version ?? 1),
  }
}

function attachMockReadState(policy: Policy, myConfirmations: MockReadConfirmation[]): Policy {
  const required = Boolean(policy.readConfirmationRequired)
  const currentVersion = policy.readConfirmationVersion ?? policy.version
  const latest = myConfirmations
    .filter((row) => row.policyId === policy.id)
    .sort((a, b) => b.policyVersion - a.policyVersion)[0] ?? null
  const confirmedVersion = latest ? latest.policyVersion : null
  const confirmedAt = latest ? latest.confirmedAt : null
  const confirmed = confirmedVersion === currentVersion
  return {
    ...policy,
    readConfirmationRequired: required,
    readConfirmationVersion: currentVersion,
    readConfirmedVersion: confirmedVersion,
    readConfirmedAt: confirmedAt,
    needsReadConfirmation: required && policy.status === 'active' && !confirmed,
  }
}

function readMockConfirmations(): MockReadConfirmation[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(readConfirmationsStorageKey) ?? '[]')
    return Array.isArray(parsed) ? parsed as MockReadConfirmation[] : []
  } catch { return [] }
}

function writeMockConfirmations(rows: MockReadConfirmation[]) {
  try { window.localStorage.setItem(readConfirmationsStorageKey, JSON.stringify(rows)) }
  catch { throw new Error('Your browser could not save your confirmation.') }
}

function maybeFailReadConfirmMock() {
  let failure: string | null
  try { failure = window.sessionStorage.getItem('mock-fail:policy-read-confirm') } catch { return }
  if (!failure) return
  if (failure === 'offline') throw new ApiError('Couldn’t save this. Check your connection, then try again.', 0)
  if (failure === 'not_active') {
    throw new ApiError("This policy is off. You don't need to confirm.", HttpStatus.Conflict, {
      reason: 'not_active',
      body: { reason: 'not_active', message: "This policy is off. You don't need to confirm." },
    })
  }
  if (failure === 'not_required') {
    throw new ApiError('This policy does not ask people to confirm reading it.', HttpStatus.Conflict, {
      reason: 'not_required',
      body: { reason: 'not_required', message: 'This policy does not ask people to confirm reading it.' },
    })
  }
  throw new ApiError('Couldn’t save this. Check your connection, then try again.', 500)
}

function maybeFailReadSettingMock() {
  const failure = readSessionString('mock-fail:policy-read-setting')
  if (!failure) return
  if (failure === 'offline') throw new ApiError('Couldn’t save this. Check your connection, then try again.', 0)
  throw new ApiError('Couldn’t save this. Check your connection, then try again.', 500)
}

function readMockReminders(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(readRemindersStorageKey) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {}
  } catch { return {} }
}

function writeMockReminders(map: Record<string, string>) {
  try { window.localStorage.setItem(readRemindersStorageKey, JSON.stringify(map)) }
  catch { /* ignore storage errors in mock mode */ }
}

function writeLocalPolicies(policies: Policy[]) {
  try { window.localStorage.setItem(storageKey, JSON.stringify(policies)) }
  catch { throw new Error('Your browser could not save local data. Check its storage settings and try again.') }
}

function daysAgo(amount: number) { const date = new Date(); date.setDate(date.getDate() - amount); date.setHours(9, 0, 0, 0); return date.toISOString() }
function sampleDateOffset(offset: number) { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
function getSampleRange(id?: string) {
  if (id === 'sample-accessibility') return { from: sampleDateOffset(-2), until: sampleDateOffset(7) }
  if (id === 'sample-incident') return { from: sampleDateOffset(3), until: sampleDateOffset(8) }
  return null
}
