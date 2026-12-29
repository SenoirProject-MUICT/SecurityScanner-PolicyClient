import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { notificationChannelKeys, notificationChannels } from './api'
import type {
  ChannelCreateInput,
  ChannelUpdateInput,
  ChannelWebhookReplaceInput,
  NotificationChannel,
  NotificationChannelList,
} from './types'

export function useNotificationChannels(workspaceId: string | null | undefined, options: { enabled?: boolean } = {}) {
  const id = workspaceId ?? ''
  return useQuery({
    queryKey: notificationChannelKeys.list(id),
    queryFn: ({ signal }) => notificationChannels.list(id, signal),
    enabled: Boolean(workspaceId) && (options.enabled ?? true),
    staleTime: 30_000,
    retry: false,
  })
}

export function useNotificationChannelActions(workspaceId: string) {
  const client = useQueryClient()

  const syncList = (updated?: NotificationChannel) => {
    if (updated) {
      client.setQueryData(notificationChannelKeys.detail(workspaceId, updated.id), updated)
      // Merge into the cached list so a failed follow-up refetch preserves confirmed state and revision.
      client.setQueryData<NotificationChannelList>(notificationChannelKeys.list(workspaceId), (current) => {
        if (!current) return current
        const exists = current.items.some((item) => item.id === updated.id)
        const items = exists
          ? current.items.map((item) => (item.id === updated.id ? updated : item))
          : [...current.items, updated]
        return { ...current, items }
      })
    }
    return client.invalidateQueries({ queryKey: notificationChannelKeys.list(workspaceId) })
  }

  const create = useMutation({
    mutationFn: (input: ChannelCreateInput) => notificationChannels.create(workspaceId, input),
    onSuccess: (created) => syncList(created),
  })

  const update = useMutation({
    mutationFn: ({ channelId, input }: { channelId: string; input: ChannelUpdateInput }) =>
      notificationChannels.update(workspaceId, channelId, input),
    onSuccess: (updated) => syncList(updated),
  })

  const pause = useMutation({
    mutationFn: (channelId: string) => notificationChannels.pause(workspaceId, channelId),
    onSuccess: (updated) => syncList(updated),
  })

  const resume = useMutation({
    mutationFn: (channelId: string) => notificationChannels.resume(workspaceId, channelId),
    onSuccess: (updated) => syncList(updated),
  })

  const testSaved = useMutation({
    mutationFn: (channelId: string) => notificationChannels.testSaved(workspaceId, channelId),
    onSuccess: (result) => syncList(result.channel ?? undefined),
  })

  const replaceWebhook = useMutation({
    mutationFn: ({ channelId, input }: { channelId: string; input: ChannelWebhookReplaceInput }) =>
      notificationChannels.replaceWebhook(workspaceId, channelId, input),
    onSuccess: (updated) => syncList(updated),
  })

  const remove = useMutation({
    mutationFn: (channelId: string) => notificationChannels.remove(workspaceId, channelId),
    onSuccess: (_data, channelId) => {
      client.removeQueries({ queryKey: notificationChannelKeys.detail(workspaceId, channelId) })
      return client.invalidateQueries({ queryKey: notificationChannelKeys.list(workspaceId) })
    },
  })

  return { create, update, pause, resume, testSaved, replaceWebhook, remove }
}
