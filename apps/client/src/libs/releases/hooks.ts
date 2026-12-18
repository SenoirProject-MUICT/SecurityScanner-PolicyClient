import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { getWhatsNew, markWhatsNewRead, type WhatsNew } from './api'

export const whatsNewKey = ['me', 'whats-new'] as const

// Each user gets one read attempt per version per page load: a failed save (5xx, offline, the API's own
// rate limit) must not turn into an endless stream of retries while the sheet or section stays open.
const attempted = new Set<string>()

/**
 * Release notes and the person's own read-state. A failure (GitHub, the network, an old server)
 * leaves `data` empty, which every caller treats as "nothing unread": it never breaks a page.
 */
export function useWhatsNew() {
  const { user } = useAuth()
  const userId = user?.id
  const client = useQueryClient()
  const query = useQuery({
    queryKey: whatsNewKey,
    queryFn: getWhatsNew,
    enabled: Boolean(user),
    staleTime: 10 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const read = useMutation({
    mutationFn: markWhatsNewRead,
    onMutate: async (version) => {
      await client.cancelQueries({ queryKey: whatsNewKey })
      const previous = client.getQueryData<WhatsNew>(whatsNewKey)
      if (previous) client.setQueryData<WhatsNew>(whatsNewKey, { ...previous, unread: null, lastReadVersion: version })
      return { previous }
    },
    // Quietly put the label back: a failed save is not worth a toast.
    onError: (_error, _version, context) => { if (context?.previous) client.setQueryData(whatsNewKey, context.previous) },
  })
  const { mutate } = read
  const markRead = useCallback((version: string) => {
    if (!userId) return
    const key = JSON.stringify([userId, version])
    if (attempted.has(key)) return
    attempted.add(key)
    mutate(version)
  }, [mutate, userId])
  return { data: query.data, unread: query.data?.unread ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch, isFetching: query.isFetching, markRead }
}
