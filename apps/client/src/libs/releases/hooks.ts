import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { getWhatsNew, markWhatsNewRead, type WhatsNew } from './api'

export const whatsNewKey = ['me', 'whats-new'] as const

/**
 * Release notes and the person's own read-state. A failure (GitHub, the network, an old server)
 * leaves `data` empty, which every caller treats as "nothing unread": it never breaks a page.
 */
export function useWhatsNew() {
  const { user } = useAuth()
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
  const markRead = useCallback((version: string) => mutate(version), [mutate])
  return { data: query.data, unread: query.data?.unread ?? null, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch, isFetching: query.isFetching, markRead }
}
