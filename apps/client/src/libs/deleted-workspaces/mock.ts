import { ApiError } from '@/libs/api/client'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import type { DeletedWorkspace, DeletedWorkspacePage, DeletedWorkspaceService, RestoreWorkspaceInput, RestoredWorkspace } from './types'

const WORKSPACE_STORE = 'policy-desk.mock-workspaces.v1'
const AUTH_STORE = 'policy-desk.mock-auth.v1'
const RESTORE_ERROR_KEY = 'zentra.mock.restore.error'
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

type StoredWorkspace = {
  id: string
  name: string
  createdAt: string
  lifecycleState?: 'active' | 'deleted' | 'purging'
  deletedAt?: string
  purgeAfter?: string
  lifecycleRevision?: number
  hasIntegrations?: boolean
  policyReviewEnabled?: boolean
  bannerUrl?: string
  bannerIconUrl?: string
  bannerPlaceholder?: string
}

type StoredMember = {
  id: string
  workspaceId: string
  userId: string | null
  email?: string
  name?: string
  role: string
  status: string
  isDefault?: boolean
  createdAt?: string
}

type StoredData = { workspaces: StoredWorkspace[]; members: StoredMember[] }

function readData(): StoredData {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(WORKSPACE_STORE) ?? '{"workspaces":[],"members":[]}') as Partial<StoredData>
    return {
      workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
      members: Array.isArray(parsed.members) ? parsed.members : [],
    }
  } catch {
    return { workspaces: [], members: [] }
  }
}

function writeData(data: StoredData) {
  window.localStorage.setItem(WORKSPACE_STORE, JSON.stringify(data))
}

function currentUserId() {
  try {
    return (JSON.parse(window.localStorage.getItem(AUTH_STORE) ?? 'null') as { id?: string } | null)?.id ?? null
  } catch {
    return null
  }
}

function isOwnerMember(member: StoredMember, userId: string) {
  return member.userId === userId && member.role === 'owner' && member.status === 'active'
}

function stateOf(workspace: StoredWorkspace): 'deleted' | 'purging' {
  return workspace.lifecycleState === 'purging' ? 'purging' : 'deleted'
}

function toDeleted(workspace: StoredWorkspace): DeletedWorkspace {
  const deletedAt = workspace.deletedAt ?? workspace.createdAt
  return {
    id: workspace.id,
    name: workspace.name,
    deletedAt,
    purgeAfter: workspace.purgeAfter ?? new Date(Date.parse(deletedAt) + THIRTY_DAYS_MS).toISOString(),
    state: stateOf(workspace),
    revision: workspace.lifecycleRevision ?? 1,
  }
}

function throwConfiguredRestoreError() {
  const mode = window.localStorage.getItem(RESTORE_ERROR_KEY)
  if (!mode) return
  if (mode === 'window_closed') throw new ApiError('The 30-day restore window for this workspace has closed.', 410, { code: 'restore_window_closed' })
  if (mode === 'revision_conflict') throw new ApiError('This workspace changed before it could be restored. Refresh and try again.', 409, { code: 'revision_conflict' })
  if (mode === 'not_found') throw new ApiError('This workspace could not be found.', 404, { code: 'not_found' })
  if (mode === 'invalid_name') throw new ApiError('Enter a workspace name up to 100 characters.', 422, { code: 'invalid_name' })
  if (mode === 'already_active') throw new ApiError('This workspace is already active.', 409, { code: 'already_active' })
}

export const mockDeletedWorkspaceService: DeletedWorkspaceService = {
  async listDeleted({ cursor = null, limit = 50 } = {}): Promise<DeletedWorkspacePage> {
    await simulateMockLoading('deleted-workspaces')
    failMockRequest('deleted-workspaces')
    const userId = currentUserId()
    if (!userId) throw new ApiError('Sign in to see deleted workspaces.', 401)
    const data = readData()
    const ownedIds = new Set(data.members.filter((member) => isOwnerMember(member, userId)).map((member) => member.workspaceId))
    const all = data.workspaces
      .filter((workspace) => ownedIds.has(workspace.id) && (workspace.lifecycleState === 'deleted' || workspace.lifecycleState === 'purging'))
      .sort((a, b) => Date.parse(b.deletedAt ?? '') - Date.parse(a.deletedAt ?? ''))
      .map(toDeleted)
    const start = cursor ? Math.max(0, Number(cursor) || 0) : 0
    const items = all.slice(start, start + limit)
    const nextCursor = start + limit < all.length ? String(start + limit) : null
    return { items, nextCursor }
  },

  async restore(workspaceId, input: RestoreWorkspaceInput = {}): Promise<RestoredWorkspace> {
    await simulateMockLoading('deleted-workspace-restore')
    failMockRequest('deleted-workspace-restore')
    throwConfiguredRestoreError()
    const userId = currentUserId()
    if (!userId) throw new ApiError('Your session has ended. Sign in again.', 401)
    const data = readData()
    const workspace = data.workspaces.find((item) => item.id === workspaceId)
    const isOwner = data.members.some((member) => member.workspaceId === workspaceId && isOwnerMember(member, userId))
    if (!workspace || !isOwner) throw new ApiError('This workspace could not be found.', 404, { code: 'not_found' })
    if ((workspace.lifecycleState ?? 'active') === 'active') {
      throw new ApiError('This workspace is already active.', 409, { code: 'already_active' })
    }
    if (workspace.lifecycleState === 'purging' || (workspace.purgeAfter && Date.parse(workspace.purgeAfter) <= Date.now())) {
      throw new ApiError('The 30-day restore window for this workspace has closed.', 410, { code: 'restore_window_closed' })
    }
    const currentRevision = workspace.lifecycleRevision ?? 1
    if (input.revision !== undefined && input.revision !== currentRevision) {
      throw new ApiError('This workspace changed before it could be restored. Refresh and try again.', 409, { code: 'revision_conflict' })
    }
    let nextName = workspace.name
    if (input.name !== undefined) {
      nextName = input.name.trim()
      if (!nextName || nextName.length > 100) {
        throw new ApiError('Enter a workspace name up to 100 characters.', 422, { code: 'invalid_name' })
      }
    }
    workspace.lifecycleState = 'active'
    delete workspace.deletedAt
    delete workspace.purgeAfter
    workspace.lifecycleRevision = currentRevision + 1
    workspace.name = nextName
    // Restore a default only when this owner has no other active default workspace.
    const activeIds = new Set(data.workspaces.filter((item) => (item.lifecycleState ?? 'active') === 'active').map((item) => item.id))
    const hasActiveDefault = data.members.some((member) => member.userId === userId && member.status === 'active' && member.isDefault && activeIds.has(member.workspaceId))
    if (!hasActiveDefault) {
      const own = data.members.find((member) => member.workspaceId === workspaceId && member.userId === userId && member.status === 'active')
      if (own) own.isDefault = true
    }
    writeData(data)
    return {
      workspaceId: workspace.id,
      name: nextName,
      state: 'active',
      revision: workspace.lifecycleRevision,
      integrationState: workspace.hasIntegrations ? 'paused' : 'none',
    }
  },
}
