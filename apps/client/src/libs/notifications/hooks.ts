import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '@/stores/auth-store'
import { notificationsDelivery } from './delivery'
import { notificationRepository } from './index'
import type { AppNotification, FeedFilters, FeedPage, MarkAllInput, UnreadCount } from './types'

const COUNT_KEY = ['notifications', 'count'] as const
const FEED_KEY = ['notifications', 'feed'] as const
type Feed = InfiniteData<FeedPage, string | undefined>

/** The cheap call: polled every minute and on window focus, only while the tab is visible. */
export function useUnreadCount() {
  const { user } = useAuth()
  return useQuery({
    queryKey: COUNT_KEY,
    queryFn: () => notificationRepository.count(),
    enabled: Boolean(user),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

/** Pages of the feed, newest first. It refetches when the count says something newer exists. */
export function useNotificationFeed(filters: FeedFilters, { enabled, pageSize }: { enabled: boolean; pageSize: number }) {
  const count = useUnreadCount()
  const query = useInfiniteQuery({
    queryKey: [...FEED_KEY, filters, pageSize],
    queryFn: ({ pageParam }) => notificationRepository.list(filters, pageSize, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    // The badge can discover an arrival while the feed is closed.
    staleTime: 0,
    retry: false,
  })
  const newestAt = count.data?.newestAt
  const seen = useRef(newestAt)
  const { refetch, isSuccess } = query
  useEffect(() => {
    // Reacting to the server saying "there is something newer" is the one place an effect is right.
    if (newestAt === seen.current) return
    seen.current = newestAt
    if (enabled && isSuccess) void refetch()
  }, [newestAt, enabled, isSuccess, refetch])
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
  return { items, query }
}

/**
 * The list someone is reading never moves. While it is on screen, items newer than the newest
 * one shown wait in `pending`; `key` names the filters, and changing it starts over; revealPending() adds them. Closing and reopening starts over.
 */
export function useFeedSnapshot(
  items: AppNotification[],
  { active, key = '', isRefreshing = false }: { active: boolean; key?: string; isRefreshing?: boolean },
) {
  const [baseline, setBaseline] = useState<{ key: string; ids: Set<string>; newest: number } | null>(null)
  // A different filter is a different list: nothing in it is "new" compared with the old one.
  if (baseline && (!active || baseline.key !== key)) setBaseline(null)
  const ready = active && !isRefreshing && items.length > 0
  if (ready && !baseline) setBaseline({ key, ids: new Set(items.map((item) => item.id)), newest: Math.max(...items.map((item) => Date.parse(item.createdAt))) })
  // With nothing shown yet there is nothing to protect: the first item just appears.
  const pending = baseline ? items.filter((item) => !baseline.ids.has(item.id) && Date.parse(item.createdAt) > baseline.newest) : []
  const hidden = new Set(pending.map((item) => item.id))
  const visible = baseline ? items.filter((item) => !hidden.has(item.id)) : items
  function revealPending() { setBaseline(null) }
  return { visible, pending, revealPending }
}

function patchFeeds(client: ReturnType<typeof useQueryClient>, change: (item: AppNotification) => AppNotification) {
  client.setQueriesData<Feed>({ queryKey: FEED_KEY }, (data) => data && { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.map(change) })) })
}

function allCachedItems(client: ReturnType<typeof useQueryClient>) {
  const items = new Map<string, AppNotification>()
  for (const [, data] of client.getQueriesData<Feed>({ queryKey: FEED_KEY })) for (const page of data?.pages ?? []) for (const item of page.items) items.set(item.id, item)
  return items
}

/** Optimistic: rows and the count change at once; a failure puts them back and says so. */
export function useMarkRead() {
  const client = useQueryClient()
  const { t } = useTranslation('errors')
  return useMutation({
    mutationFn: ({ ids, read }: { ids: string[]; read: boolean }) => ids.length === 1 ? notificationRepository.markOne(ids[0], read) : notificationRepository.markMany(ids, read),
    onMutate: async ({ ids, read }) => {
      await client.cancelQueries({ queryKey: ['notifications'] })
      const previous = { feeds: client.getQueriesData<Feed>({ queryKey: FEED_KEY }), count: client.getQueryData<UnreadCount>(COUNT_KEY) }
      const cached = allCachedItems(client)
      const delta = ids.reduce((sum, id) => { const item = cached.get(id); return item && Boolean(item.readAt) !== read ? sum + (read ? -1 : 1) : sum }, 0)
      const now = new Date().toISOString()
      patchFeeds(client, (item) => ids.includes(item.id) ? { ...item, readAt: read ? item.readAt ?? now : null } : item)
      client.setQueryData<UnreadCount>(COUNT_KEY, (count) => count && { ...count, count: Math.max(0, count.count + delta) })
      return previous
    },
    onError: (_error, _variables, previous) => {
      for (const [key, data] of previous?.feeds ?? []) client.setQueryData(key, data)
      if (previous?.count) client.setQueryData(COUNT_KEY, previous.count)
      toast.error(t('notifications.toast.updateFailedTitle'), { description: t('notifications.toast.retryHint') })
    },
    onSettled: () => client.invalidateQueries({ queryKey: COUNT_KEY }),
  })
}

export function useMarkAllRead() {
  const client = useQueryClient()
  const { t } = useTranslation('errors')
  return useMutation({
    mutationFn: (input: MarkAllInput) => notificationRepository.markAll(input),
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: ['notifications'] })
      const previous = { feeds: client.getQueriesData<Feed>({ queryKey: FEED_KEY }), count: client.getQueryData<UnreadCount>(COUNT_KEY) }
      const now = new Date().toISOString()
      const affects = (item: AppNotification) => !item.readAt && item.createdAt <= input.upTo && (!input.category || item.category === input.category) && (!input.workspaceId || item.workspace?.id === input.workspaceId)
      const delta = [...allCachedItems(client).values()].filter(affects).length
      patchFeeds(client, (item) => affects(item) ? { ...item, readAt: now } : item)
      client.setQueryData<UnreadCount>(COUNT_KEY, (count) => count && { ...count, count: Math.max(0, count.count - delta) })
      return previous
    },
    onError: (_error, _variables, previous) => {
      for (const [key, data] of previous?.feeds ?? []) client.setQueryData(key, data)
      if (previous?.count) client.setQueryData(COUNT_KEY, previous.count)
      toast.error(t('notifications.toast.markAllReadFailedTitle'), { description: t('notifications.toast.retryHint') })
    },
    onSettled: () => client.invalidateQueries({ queryKey: COUNT_KEY }),
  })
}

/** Lets the delivery layer (a realtime channel later) refresh both queries. */
export function useDeliverySignal() {
  const client = useQueryClient()
  const { user } = useAuth()
  const userId = user?.id
  useEffect(() => {
    if (!userId) return
    return notificationsDelivery.subscribe(userId, () => { void client.invalidateQueries({ queryKey: ['notifications'] }) })
  }, [client, userId])
}

/** One minute timer for relative times while something is open; it changes text, never layout. */
export function useMinuteClock(active: boolean) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}
