import type { LabelRepository, PolicyLabel } from './types'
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
    if (name !== existing.name) updateStoredPolicies(existing.name, name, workspaceId)
    saveLabels(current.map((label) => label.id === id ? updated : label))
    return updated
  },
  async delete(id, workspaceId) {
    await simulateMockLoading('labels-delete')
    const current = readLabels()
    const existing = current.find((label) => label.id === id && label.workspaceId === workspaceId)
    if (!existing) return
    // Labels still assigned to policies can't be deleted; remove them from those policies first.
    const inUse = countPoliciesUsing(existing.name, workspaceId)
    if (inUse) throw new Error(`This label is used by ${inUse} ${inUse === 1 ? 'policy' : 'policies'}. Remove it from ${inUse === 1 ? 'that policy' : 'those policies'} first.`)
    const rest = current.filter((label) => label.id !== id)
    saveLabels(rest)
    if (!rest.some((label) => label.workspaceId === workspaceId)) window.localStorage.setItem(emptiedKey, JSON.stringify([...emptiedWorkspaces(), workspaceId]))
  },
}

/** The mock library's names, for the policy mock's "does this label still exist?" check. */
export function mockLibraryLabelNames(workspaceId: string) {
  return readLabels().filter((label) => label.workspaceId === workspaceId).map((label) => label.name)
}

function countPoliciesUsing(name: string, workspaceId: string) {
  try {
    const policies: unknown = JSON.parse(window.localStorage.getItem('policy-desk.policies.v2') ?? window.localStorage.getItem('policy-desk.policies.v1') ?? '[]')
    if (!Array.isArray(policies)) return 0
    return policies.filter((policy) => {
      const row = policy as { labels?: unknown; workspaceId?: string; ownerId?: string }
      return (row.workspaceId ?? getMockWorkspaceId(row.ownerId ?? 'mock-demo-user')) === workspaceId && Array.isArray(row.labels) && row.labels.includes(name)
    }).length
  } catch { return 0 }
}

function updateStoredPolicies(oldName: string, newName: string, workspaceId: string) {
  for (const key of ['policy-desk.policies.v2', 'policy-desk.policies.v1']) {
    try {
      const stored = window.localStorage.getItem(key)
      if (!stored) continue
      const policies: unknown = JSON.parse(stored)
      if (!Array.isArray(policies)) continue
      const updated = policies.map((policy) => {
        if (!policy || typeof policy !== 'object') return policy
        const row = policy as { labels?: unknown; workspaceId?: string; ownerId?: string }
        const policyWorkspaceId = row.workspaceId ?? getMockWorkspaceId(row.ownerId ?? 'mock-demo-user')
        if (policyWorkspaceId !== workspaceId || !Array.isArray(row.labels) || !row.labels.includes(oldName)) return policy
        return { ...row, labels: row.labels.map((label) => label === oldName ? newName : label) }
      })
      window.localStorage.setItem(key, JSON.stringify(updated))
      for (const [index, policy] of updated.entries()) if (policy !== policies[index]) recordRename(policy as StoredPolicy, (policies[index] as StoredPolicy).labels, workspaceId)
    } catch { throw new Error('Could not update policies that use this label. Try again.') }
  }
}

function emptiedWorkspaces(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(emptiedKey) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}

type StoredPolicy = { id: string; name: string; labels: string[]; version?: number }

function recordRename(policy: StoredPolicy, before: string[], workspaceId: string) {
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
