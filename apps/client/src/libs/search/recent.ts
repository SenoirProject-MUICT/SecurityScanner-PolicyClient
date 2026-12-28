import { canOpenSearchItem } from './match.ts'
import {
  SEARCH_GROUP_ORDER,
  type RecentSearchItem,
  type SearchIconKind,
  type SearchPermission,
  type SearchPermissionContext,
  type SearchPolicyLifecycle,
  type SearchStatusTone,
} from './types.ts'

export const RECENT_SEARCH_STORAGE_KEY = 'zentra.search.recent.v1'
export const MAX_RECENT_ITEMS = 5

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

type StoredRecentState = {
  version: 1
  ownerUserId: string
  workspaces: Record<string, RecentSearchItem[]>
}

const VALID_GROUPS = new Set<string>(SEARCH_GROUP_ORDER)
const VALID_ICONS = new Set<string>([
  'policy', 'pullRequest', 'pullRequestMerged', 'pullRequestClosed',
  'review', 'repository', 'member', 'overview', 'page', 'settings', 'help',
])
const VALID_TONES = new Set<string>(['ok', 'warn', 'muted', 'bad', 'open', 'merged', 'closed'])
const VALID_LIFECYCLES = new Set<string>(['active', 'scheduled', 'pending', 'rejected', 'draft', 'inactive'])
const VALID_PERMISSIONS = new Set<string>([
  'reviewScans', 'manageMembers', 'workspaceSettings', 'accessTrainingData',
  'manageApiKeys', 'readAuditLog', 'draftWithAi', 'platformOwner', 'ownershipOffer',
])

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** Accepts only app-relative routes or `?settings=...` overlay paths; rejects external or script URLs. */
export function isSafeInternalPath(path: string): boolean {
  if (!path || path.length > 512) return false
  if (path.startsWith('?')) return true
  if (!path.startsWith('/')) return false
  if (path.startsWith('//')) return false
  if (path.includes('\\')) return false
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

function sanitizeRecentItem(raw: unknown): RecentSearchItem | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || !value.id || value.id.length > 200) return null
  if (typeof value.group !== 'string' || !VALID_GROUPS.has(value.group)) return null
  if (typeof value.title !== 'string' || !value.title || value.title.length > 300) return null
  if (typeof value.subtitle !== 'string' || value.subtitle.length > 300) return null
  if (typeof value.to !== 'string' || !isSafeInternalPath(value.to)) return null
  if (typeof value.icon !== 'string' || !VALID_ICONS.has(value.icon)) return null

  const item: RecentSearchItem = {
    id: value.id,
    group: value.group as RecentSearchItem['group'],
    title: value.title,
    subtitle: value.subtitle,
    to: value.to,
    icon: value.icon as SearchIconKind,
  }
  if (typeof value.statusLabel === 'string' && value.statusLabel.length <= 80) {
    item.statusLabel = value.statusLabel
  }
  if (typeof value.statusTone === 'string' && VALID_TONES.has(value.statusTone)) {
    item.statusTone = value.statusTone as SearchStatusTone
  }
  if (typeof value.policyLifecycle === 'string' && VALID_LIFECYCLES.has(value.policyLifecycle)) {
    item.policyLifecycle = value.policyLifecycle as SearchPolicyLifecycle
  }
  if (typeof value.requiredPermission === 'string' && VALID_PERMISSIONS.has(value.requiredPermission)) {
    item.requiredPermission = value.requiredPermission as SearchPermission
  }
  return item
}

function readRawState(storage: StorageLike | null): StoredRecentState | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(RECENT_SEARCH_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredRecentState>
    if (parsed.version !== 1 || typeof parsed.ownerUserId !== 'string' || !parsed.ownerUserId) return null
    if (!parsed.workspaces || typeof parsed.workspaces !== 'object' || Array.isArray(parsed.workspaces)) return null
    return {
      version: 1,
      ownerUserId: parsed.ownerUserId,
      workspaces: parsed.workspaces as Record<string, RecentSearchItem[]>,
    }
  } catch {
    return null
  }
}

function writeRawState(storage: StorageLike | null, state: StoredRecentState | null) {
  if (!storage) return
  try {
    if (!state) storage.removeItem(RECENT_SEARCH_STORAGE_KEY)
    else storage.setItem(RECENT_SEARCH_STORAGE_KEY, JSON.stringify(state))
  } catch {
    /* private mode or quota full: ignore */
  }
}

export function clearRecentSearches(storage: StorageLike | null = getDefaultStorage()) {
  writeRawState(storage, null)
}

export function readRecentSearches(
  storage: StorageLike | null,
  userId: string,
  workspaceId: string,
  permissions: SearchPermissionContext,
): RecentSearchItem[] {
  if (!userId || !workspaceId) return []
  const state = readRawState(storage)
  if (!state) return []
  // A different account reading storage immediately wipes the previous account's items.
  if (state.ownerUserId !== userId) {
    clearRecentSearches(storage)
    return []
  }
  const rawList = state.workspaces[workspaceId]
  if (!Array.isArray(rawList)) return []
  const items: RecentSearchItem[] = []
  for (const entry of rawList) {
    const sanitized = sanitizeRecentItem(entry)
    if (!sanitized) continue
    if (!canOpenSearchItem(sanitized, permissions)) continue
    items.push(sanitized)
    if (items.length >= MAX_RECENT_ITEMS) break
  }
  return items
}

export function recordRecentSearch(
  storage: StorageLike | null,
  userId: string,
  workspaceId: string,
  item: RecentSearchItem,
) {
  if (!userId || !workspaceId) return
  const sanitized = sanitizeRecentItem(item)
  if (!sanitized) return
  const existing = readRawState(storage)
  const base: StoredRecentState = existing && existing.ownerUserId === userId
    ? { version: 1, ownerUserId: userId, workspaces: { ...existing.workspaces } }
    : { version: 1, ownerUserId: userId, workspaces: {} }
  const current = Array.isArray(base.workspaces[workspaceId])
    ? base.workspaces[workspaceId].map(sanitizeRecentItem).filter((entry): entry is RecentSearchItem => entry !== null)
    : []
  const next = [sanitized, ...current.filter((entry) => entry.id !== sanitized.id)].slice(0, MAX_RECENT_ITEMS)
  base.workspaces[workspaceId] = next
  writeRawState(storage, base)
}

export type PruneRecentOptions = {
  /** Present only once the workspace list has loaded without error. */
  allowedWorkspaceIds?: Iterable<string>
  /** Present only for workspaces whose active role is known. */
  rolesByWorkspace?: Record<string, SearchPermissionContext['role']>
  /** Optional known platform/feature flags; omitted values keep items that depend on them. */
  isPlatformOwner?: boolean
  hasOwnershipOffer?: boolean
  draftWithAiEnabled?: boolean
}

function shouldKeepForKnownAccess(
  item: RecentSearchItem,
  role: SearchPermissionContext['role'],
  options: PruneRecentOptions,
): boolean {
  const roleKnown = role === 'owner' || role === 'security_admin' || role === 'reviewer'
  const isOwner = role === 'owner'
  const isWriter = role === 'owner' || role === 'security_admin'

  if (roleKnown) {
    if (item.group === 'reviews' && !isWriter) return false
    if (item.group === 'members' && !isOwner) return false
  }

  switch (item.requiredPermission) {
    case undefined:
      return true
    case 'reviewScans':
    case 'accessTrainingData':
    case 'manageApiKeys':
    case 'readAuditLog':
      return roleKnown ? isWriter : true
    case 'manageMembers':
    case 'workspaceSettings':
      return roleKnown ? isOwner : true
    case 'draftWithAi':
      if (roleKnown && !isWriter) return false
      if (typeof options.draftWithAiEnabled === 'boolean') return options.draftWithAiEnabled
      return true
    case 'platformOwner':
      if (typeof options.isPlatformOwner === 'boolean') return options.isPlatformOwner
      return true
    case 'ownershipOffer':
      if (typeof options.isPlatformOwner === 'boolean' && typeof options.hasOwnershipOffer === 'boolean') {
        return options.hasOwnershipOffer && !options.isPlatformOwner
      }
      return true
  }
}

/**
 * Deletes stored recent items for lost workspaces or revoked permissions once access data has
 * loaded without error. Omitted options mean "still loading or failed" and never delete items.
 */
export function pruneRecentSearches(
  storage: StorageLike | null,
  userId: string,
  options: PruneRecentOptions,
) {
  if (!userId) return
  const existing = readRawState(storage)
  if (!existing) return
  if (existing.ownerUserId !== userId) {
    clearRecentSearches(storage)
    return
  }

  const allowedSet = options.allowedWorkspaceIds ? new Set(options.allowedWorkspaceIds) : null
  const nextWorkspaces: Record<string, RecentSearchItem[]> = {}
  let changed = false

  for (const [workspaceId, rawList] of Object.entries(existing.workspaces)) {
    if (allowedSet && !allowedSet.has(workspaceId)) {
      changed = true
      continue
    }
    if (!Array.isArray(rawList)) {
      changed = true
      continue
    }
    const role = options.rolesByWorkspace?.[workspaceId]
    const kept: RecentSearchItem[] = []
    for (const entry of rawList) {
      const sanitized = sanitizeRecentItem(entry)
      if (!sanitized) {
        changed = true
        continue
      }
      if (!shouldKeepForKnownAccess(sanitized, role, options)) {
        changed = true
        continue
      }
      kept.push(sanitized)
    }
    if (kept.length > 0) nextWorkspaces[workspaceId] = kept
    else changed = true
  }

  if (Object.keys(nextWorkspaces).length === 0) {
    clearRecentSearches(storage)
  } else if (changed) {
    writeRawState(storage, { ...existing, workspaces: nextWorkspaces })
  }
}

export function clearWorkspaceRecentSearches(
  storage: StorageLike | null,
  userId: string,
  workspaceId: string,
) {
  if (!userId || !workspaceId) return
  const existing = readRawState(storage)
  if (!existing) return
  if (existing.ownerUserId !== userId) {
    clearRecentSearches(storage)
    return
  }
  const nextWorkspaces = { ...existing.workspaces }
  delete nextWorkspaces[workspaceId]
  if (Object.keys(nextWorkspaces).length === 0) clearRecentSearches(storage)
  else writeRawState(storage, { ...existing, workspaces: nextWorkspaces })
}
