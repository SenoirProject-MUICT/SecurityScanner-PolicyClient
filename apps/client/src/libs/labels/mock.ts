import { MAX_CHOICES_PER_REQUEST, MAX_POLICY_LABELS, type LabelRepository, type PolicyLabel } from './types'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { addMockHistory, labelChangeNote } from '@/libs/policies/mock-history'
import { getMockWorkspaceAccess, getMockWorkspaceId } from '@/libs/workspaces/mock'
import { BRAND } from '@/constants/brand'
import { ApiError } from '@/libs/api/client'
import { labelColor } from './tone'

const storageKey = 'policy-desk.labels.v1'
// Workspaces whose last label was deleted. They stay empty instead of getting the starting labels again.
const emptiedKey = 'policy-desk.labels.emptied.v1'
const defaults = ['Engineering', 'Security', 'Product', 'Operations'].map((name, index) => ({
  id: `default-label-${index}`, workspaceId: getMockWorkspaceId('mock-demo-user'), name, ownerId: 'mock-demo-user', createdBy: BRAND.name, createdAt: new Date(0).toISOString(),
}))

export const mockLabelRepository: LabelRepository = {
  async list(workspaceId) {
    await simulateMockLoading('labels')
    failMockRequest('labels')
    const access = getMockWorkspaceAccess(workspaceId)
    if (!access.user || !access.role) throw new Error('You are not an active member of this workspace.')
    const labels = readLabels()
    const scoped = labels.filter((label) => label.workspaceId === workspaceId)
    if (!scoped.length && !emptiedWorkspaces().includes(workspaceId)) {
      const seeded = defaults.map((label) => ({ ...label, id: `${label.id}-${workspaceId}`, workspaceId }))
      saveLabels([...labels, ...seeded])
      return seeded
    }
    return scoped
  },
  async create({ name, color, description = '' }, ownerId, createdBy, workspaceId) {
    await simulateMockLoading('labels-create')
    failMockRequest('labels-create')
    const current = readLabels().filter((label) => label.workspaceId === workspaceId)
    if (current.some((label) => label.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ApiError('A label with this name already exists.', 409)
    const label: PolicyLabel = { id: crypto.randomUUID(), workspaceId, name, ownerId, createdBy, createdAt: new Date().toISOString(), color: labelColor(name, color), description }
    saveLabels([...readLabels(), label])
    return label
  },
  async update(id, { name, color, description }, workspaceId) {
    await simulateMockLoading('labels-update')
    failMockRequest('labels-update')
    const current = readLabels()
    const existing = current.find((label) => label.id === id && label.workspaceId === workspaceId)
    if (!existing) throw new ApiError('This label no longer exists.', 404)
    if (current.some((label) => label.id !== id && label.workspaceId === workspaceId && label.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ApiError('A label with this name already exists.', 409)
    // A rename keeps the colour, also one that so far came from the old name.
    const updated = { ...existing, name, color: color ?? labelColor(existing.name, existing.color), description: description ?? existing.description }
    if (name !== existing.name) relabelPolicies(workspaceId, existing.name, name)
    saveLabels(current.map((label) => label.id === id ? updated : label))
    return updated
  },
  async delete(id, workspaceId, removeFromPolicies) {
    await simulateMockLoading('labels-delete')
    failMockRequest('labels-delete')
    const existing = findLabel(id, workspaceId)
    const inUse = storedPolicies().policies.filter((policy) => usesLabel(policy, existing.name, workspaceId)).length
    if (inUse && !removeFromPolicies) throw new ApiError(`This label is used by ${inUse} ${inUse === 1 ? 'policy' : 'policies'}. Remove it from ${inUse === 1 ? 'that policy' : 'those policies'} first.`, 409)
    relabelPolicies(workspaceId, existing.name, null)
    removeLabel(id, workspaceId)
  },
  async merge(id, targetId, workspaceId) {
    await simulateMockLoading('labels-merge')
    failMockRequest('labels-merge')
    if (id === targetId) throw new ApiError('Choose a different label to merge into.', 422)
    const source = findLabel(id, workspaceId)
    const label = findLabel(targetId, workspaceId)
    const updatedCount = relabelPolicies(workspaceId, source.name, label.name)
    removeLabel(id, workspaceId)
    return { label, updatedCount }
  },
  async choosePolicies(id, { add, remove }, workspaceId) {
    await simulateMockLoading('labels-policies')
    failMockRequest('labels-policies')
    if (add.length + remove.length > MAX_CHOICES_PER_REQUEST) throw new ApiError(`Choose ${MAX_CHOICES_PER_REQUEST} policies at most.`, 422)
    if (add.some((policyId) => remove.includes(policyId))) throw new ApiError('A policy cannot be both added and removed.', 422)
    const label = findLabel(id, workspaceId)
    const { policies } = storedPolicies()
    const inWorkspace = new Set(policies.filter((policy) => workspaceOf(policy) === workspaceId).map((policy) => policy.id))
    if ([...add, ...remove].some((policyId) => !inWorkspace.has(policyId))) throw new ApiError('This policy could not be found. Refresh the page and try again.', 404)
    const skippedPolicyIds: string[] = []
    const updatedCount = changePolicyLabels(workspaceId, (policy) => {
      const has = usesLabel(policy, label.name, workspaceId)
      if (remove.includes(policy.id) && has) return policy.labels.filter((name) => !sameName(name, label.name))
      if (!add.includes(policy.id) || has) return null
      if (policy.labels.length < MAX_POLICY_LABELS) return [...policy.labels, label.name]
      skippedPolicyIds.push(policy.id)
      return null
    })
    return { label, updatedCount, skippedPolicyIds }
  },
}

function findLabel(id: string, workspaceId: string) {
  const label = readLabels().find((item) => item.id === id && item.workspaceId === workspaceId)
  if (!label) throw new ApiError('This label could not be found.', 404)
  return label
}

function removeLabel(id: string, workspaceId: string) {
  const rest = readLabels().filter((label) => label.id !== id)
  saveLabels(rest)
  if (!rest.some((label) => label.workspaceId === workspaceId)) window.localStorage.setItem(emptiedKey, JSON.stringify([...emptiedWorkspaces(), workspaceId]))
}

/** The mock library's names, for the policy mock's "does this label still exist?" check. */
export function mockLibraryLabelNames(workspaceId: string) {
  return readLabels().filter((label) => label.workspaceId === workspaceId).map((label) => label.name)
}

type StoredPolicy = { id: string; name: string; labels: string[]; version?: number; workspaceId?: string; ownerId?: string }

/** The policies as the policy mock stores them, and where. */
function storedPolicies(): { key: string; policies: StoredPolicy[] } {
  const key = window.localStorage.getItem('policy-desk.policies.v2') === null ? 'policy-desk.policies.v1' : 'policy-desk.policies.v2'
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return { key, policies: Array.isArray(parsed) ? parsed as StoredPolicy[] : [] }
  } catch { return { key, policies: [] } }
}

const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase()

const workspaceOf = (policy: StoredPolicy) => policy.workspaceId ?? getMockWorkspaceId(policy.ownerId ?? 'mock-demo-user')

function usesLabel(policy: StoredPolicy, name: string, workspaceId: string) {
  return workspaceOf(policy) === workspaceId && Array.isArray(policy.labels) && policy.labels.some((label) => sameName(label, name))
}

/** Every policy of the workspace swaps the label for `next`, or drops it, without naming a label twice. */
function relabelPolicies(workspaceId: string, name: string, next: string | null) {
  return changePolicyLabels(workspaceId, (policy) => {
    if (!usesLabel(policy, name, workspaceId)) return null
    const labels = policy.labels.flatMap((label) => sameName(label, name) ? next === null ? [] : [next] : [label])
    return labels.filter((label, index) => labels.findIndex((other) => sameName(other, label)) === index)
  })
}

/**
 * Mirrors the database: `change` gives a policy of the workspace its new labels, or null to leave it. Only the
 * labels change, so an approved policy stays approved. Returns how many policies changed.
 */
function changePolicyLabels(workspaceId: string, change: (policy: StoredPolicy) => string[] | null) {
  const { key, policies } = storedPolicies()
  const changed: { policy: StoredPolicy; before: string[] }[] = []
  const updated = policies.map((policy) => {
    const labels = workspaceOf(policy) === workspaceId ? change(policy) : null
    if (!labels) return policy
    const relabelled = { ...policy, labels }
    changed.push({ policy: relabelled, before: policy.labels })
    return relabelled
  })
  if (!changed.length) return 0
  try { window.localStorage.setItem(key, JSON.stringify(updated)) }
  catch { throw new Error('Could not update policies that use this label. Try again.') }
  for (const { policy, before } of changed) recordLabelChange(policy, before, workspaceId)
  return changed.length
}

function emptiedWorkspaces(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(emptiedKey) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}

function recordLabelChange(policy: StoredPolicy, before: string[], workspaceId: string) {
  const user = getMockWorkspaceAccess(workspaceId).user
  addMockHistory({ workspaceId, policyId: policy.id, policyName: policy.name, policyVersion: policy.version ?? 1, action: 'labels_changed', actorId: user?.id ?? '', actorName: user?.name ?? 'Unknown member', note: labelChangeNote(before, policy.labels), selfApproved: false })
}

function readLabels(): PolicyLabel[] {
  try {
    const stored = window.localStorage.getItem(storageKey)
    if (!stored) { saveLabels(defaults); return defaults }
    const parsed: unknown = JSON.parse(stored)
    return Array.isArray(parsed) ? (parsed as Partial<PolicyLabel>[]).map((label) => ({ ...label, workspaceId: label.workspaceId ?? getMockWorkspaceId(label.ownerId ?? 'mock-demo-user') }) as PolicyLabel) : defaults
  } catch { return defaults }
}
function saveLabels(labels: PolicyLabel[]) {
  try { window.localStorage.setItem(storageKey, JSON.stringify(labels)) }
  catch { throw new Error('Your browser could not save local data. Check its storage settings and try again.') }
}
