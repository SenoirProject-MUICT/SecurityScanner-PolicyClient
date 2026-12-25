import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { personName } from './describe'
import { apiQuery, isEntryId, type AuditFilters } from './filters'
import { auditRepository } from './index'
import type { AuditPerson } from './types'

/** Keyed by person and workspace, so one never sees what another loaded. */
export const auditKey = (workspaceId: string, userId: string) => ['audit-log', workspaceId, userId] as const

type Scope = { workspaceId: string; userId: string; enabled: boolean }

/** A refusal or a missing entry will not change by asking again. */
const retry = (failures: number, error: Error) => !(error instanceof ApiError && (error.status === 403 || error.status === 404)) && failures < 2

export function useAuditEntries({ workspaceId, userId, enabled }: Scope, filters: AuditFilters) {
  // One typed character changes nothing that is sent, so it must not ask again.
  const search = filters.q.trim()
  const asked = { ...filters, q: search.length >= 2 ? search : '' }
  return useInfiniteQuery({
    queryKey: [...auditKey(workspaceId, userId), 'list', asked],
    // The range is worked out on every request, so "Today" is still today after midnight.
    queryFn: ({ pageParam }) => auditRepository.list(workspaceId, apiQuery(asked, new Date()), pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled,
    retry,
    refetchOnWindowFocus: 'always',
    // The list stays while a new filter loads, but never another workspace's list.
    placeholderData: (previous, query) => query?.queryKey[1] === workspaceId ? previous : undefined,
  })
}

export function useAuditEntry({ workspaceId, userId, enabled }: Scope, entryId: string) {
  return useQuery({
    queryKey: [...auditKey(workspaceId, userId), 'entry', entryId],
    queryFn: () => auditRepository.entry(workspaceId, entryId),
    enabled: enabled && isEntryId(entryId),
    retry,
  })
}

const named = (people: AuditPerson[]) => people.map((person) => ({ ...person, name: personName(person.name) }))

export function useAuditPeople({ workspaceId, userId, enabled }: Scope) {
  return useQuery({
    queryKey: [...auditKey(workspaceId, userId), 'people'],
    queryFn: () => auditRepository.people(workspaceId),
    select: named,
    enabled,
    retry,
  })
}

/** How many entries a download would hold, asked each time the box opens. */
export function useAuditCount({ workspaceId, userId, enabled }: Scope, filters: AuditFilters) {
  return useQuery({
    queryKey: [...auditKey(workspaceId, userId), 'count', filters],
    queryFn: () => auditRepository.count(workspaceId, apiQuery(filters, new Date())),
    enabled,
    retry: false,
    gcTime: 0,
  })
}
