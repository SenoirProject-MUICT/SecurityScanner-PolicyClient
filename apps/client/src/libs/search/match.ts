import {
  SEARCH_GROUP_ORDER,
  type LocalSearchCandidate,
  type SearchGroupId,
  type SearchItem,
  type SearchPermission,
  type SearchPermissionContext,
} from './types.ts'

/** Mirrors `libs/workspaces/permissions.ts` without path aliases so unit tests can import it directly. */
export function hasSearchPermission(
  permission: SearchPermission | undefined,
  ctx: SearchPermissionContext,
): boolean {
  if (!permission) return true
  const isOwner = ctx.role === 'owner'
  const isWriter = ctx.role === 'owner' || ctx.role === 'security_admin'
  switch (permission) {
    case 'reviewScans':
    case 'accessTrainingData':
    case 'manageApiKeys':
    case 'readAuditLog':
      return isWriter
    case 'manageMembers':
    case 'workspaceSettings':
      return isOwner
    case 'draftWithAi':
      return ctx.draftWithAiEnabled && isWriter
    case 'platformOwner':
      return ctx.isPlatformOwner
    case 'ownershipOffer':
      return ctx.hasOwnershipOffer && !ctx.isPlatformOwner
  }
}

export function canOpenSearchItem(
  item: Pick<SearchItem, 'group' | 'requiredPermission'>,
  ctx: SearchPermissionContext,
): boolean {
  if (item.group === 'reviews' && !hasSearchPermission('reviewScans', ctx)) return false
  if (item.group === 'members' && !hasSearchPermission('manageMembers', ctx)) return false
  return hasSearchPermission(item.requiredPermission, ctx)
}

function scoreMatch(titleLower: string, haystackLower: string, query: string): number {
  if (titleLower === query) return 0
  if (titleLower.startsWith(query)) return 1
  if (titleLower.includes(query)) return 2
  if (haystackLower.includes(query)) return 3
  return -1
}

export function filterLocalItems(
  candidates: LocalSearchCandidate[],
  rawQuery: string,
): SearchItem[] {
  const query = rawQuery.trim().replace(/^#/, '').toLowerCase()
  if (!query) return []

  const scored: Array<{ item: SearchItem; rank: number; order: number }> = []
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!
    const titleLower = candidate.title.toLowerCase()
    const haystackLower = `${candidate.title} ${candidate.subtitle} ${candidate.keywords}`.toLowerCase()
    const rank = scoreMatch(titleLower, haystackLower, query)
    if (rank < 0) continue
    let subtitle = candidate.subtitle
    // For items without a default second line (such as policies), show the matching detail only when the title did not match.
    if (rank === 3 && !subtitle && candidate.matchDetails?.length) {
      subtitle = candidate.matchDetails.find((detail) => detail && detail.toLowerCase().includes(query)) ?? ''
    }
    scored.push({
      rank,
      order: index,
      item: {
        id: candidate.id,
        group: candidate.group,
        title: candidate.title,
        subtitle,
        to: candidate.to,
        icon: candidate.icon,
        ...(candidate.statusLabel !== undefined ? { statusLabel: candidate.statusLabel } : {}),
        ...(candidate.statusTone !== undefined ? { statusTone: candidate.statusTone } : {}),
        ...(candidate.policyLifecycle !== undefined ? { policyLifecycle: candidate.policyLifecycle } : {}),
        ...(candidate.requiredPermission !== undefined ? { requiredPermission: candidate.requiredPermission } : {}),
      },
    })
  }

  scored.sort((a, b) => a.rank - b.rank || a.order - b.order)
  return scored.map((entry) => entry.item)
}

export function groupSearchItems(items: SearchItem[]): Array<{ group: SearchGroupId; items: SearchItem[] }> {
  const buckets = new Map<SearchGroupId, SearchItem[]>()
  for (const item of items) {
    const list = buckets.get(item.group)
    if (list) list.push(item)
    else buckets.set(item.group, [item])
  }
  const result: Array<{ group: SearchGroupId; items: SearchItem[] }> = []
  for (const group of SEARCH_GROUP_ORDER) {
    const list = buckets.get(group)
    if (list && list.length > 0) result.push({ group, items: list })
  }
  return result
}
