import type { AxiosRequestConfig } from 'axios'
import { apiRequest, HttpMethod } from '@/libs/api/client'
import { mockNotificationChannels } from './mock'
import type {
  ChannelCreateInput,
  ChannelTestCandidateInput,
  ChannelTestResult,
  ChannelUpdateInput,
  ChannelWebhookReplaceInput,
  NotificationChannel,
  NotificationChannelList,
} from './types'

const mockMode = import.meta.env.VITE_DATA_MODE === 'mock'

/**
 * In mock mode, default stays offline (empty list until connected locally) so existing mock tests
 * make zero unexpected API requests. Channel specs opt into same-origin `/api/v1` HTTP fixtures.
 */
function shouldUseHttpApi(): boolean {
  return !mockMode || (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('e2e-channels-api') === '1')
}

function request<T>(path: string, config: AxiosRequestConfig) {
  return apiRequest<T>(path, mockMode ? { ...config, baseURL: '/api/v1' } : config)
}

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}/notification-channels`
const itemPath = (workspaceId: string, channelId: string) => `${base(workspaceId)}/${encodeURIComponent(channelId)}`

export const notificationChannelKeys = {
  all: (workspaceId: string) => ['notification-channels', workspaceId] as const,
  list: (workspaceId: string) => ['notification-channels', workspaceId, 'list'] as const,
  detail: (workspaceId: string, channelId: string) => ['notification-channels', workspaceId, 'detail', channelId] as const,
}

export const notificationChannels = {
  list: async (workspaceId: string, signal?: AbortSignal): Promise<NotificationChannelList> =>
    shouldUseHttpApi()
      ? request<NotificationChannelList>(base(workspaceId), { signal })
      : mockNotificationChannels.list(workspaceId),

  get: async (workspaceId: string, channelId: string, signal?: AbortSignal): Promise<NotificationChannel> =>
    shouldUseHttpApi()
      ? request<NotificationChannel>(itemPath(workspaceId, channelId), { signal })
      : mockNotificationChannels.get(workspaceId, channelId),

  testCandidate: async (workspaceId: string, data: ChannelTestCandidateInput): Promise<ChannelTestResult> =>
    shouldUseHttpApi()
      ? request<ChannelTestResult>(`${base(workspaceId)}/test`, { method: HttpMethod.Post, data })
      : mockNotificationChannels.testCandidate(workspaceId, data),

  create: async (workspaceId: string, data: ChannelCreateInput): Promise<NotificationChannel> =>
    shouldUseHttpApi()
      ? request<NotificationChannel>(base(workspaceId), { method: HttpMethod.Post, data })
      : mockNotificationChannels.create(workspaceId, data),

  testSaved: async (workspaceId: string, channelId: string): Promise<ChannelTestResult> =>
    shouldUseHttpApi()
      ? request<ChannelTestResult>(`${itemPath(workspaceId, channelId)}/test`, { method: HttpMethod.Post })
      : mockNotificationChannels.testSaved(workspaceId, channelId),

  update: async (workspaceId: string, channelId: string, data: ChannelUpdateInput): Promise<NotificationChannel> =>
    shouldUseHttpApi()
      ? request<NotificationChannel>(itemPath(workspaceId, channelId), { method: HttpMethod.Patch, data })
      : mockNotificationChannels.update(workspaceId, channelId, data),

  pause: async (workspaceId: string, channelId: string): Promise<NotificationChannel> =>
    shouldUseHttpApi()
      ? request<NotificationChannel>(`${itemPath(workspaceId, channelId)}/pause`, { method: HttpMethod.Post })
      : mockNotificationChannels.setPaused(workspaceId, channelId, true),

  resume: async (workspaceId: string, channelId: string): Promise<NotificationChannel> =>
    shouldUseHttpApi()
      ? request<NotificationChannel>(`${itemPath(workspaceId, channelId)}/resume`, { method: HttpMethod.Post })
      : mockNotificationChannels.setPaused(workspaceId, channelId, false),

  replaceWebhook: async (
    workspaceId: string,
    channelId: string,
    data: ChannelWebhookReplaceInput,
  ): Promise<NotificationChannel> =>
    shouldUseHttpApi()
      ? request<NotificationChannel>(`${itemPath(workspaceId, channelId)}/webhook`, { method: HttpMethod.Put, data })
      : mockNotificationChannels.replaceWebhook(workspaceId, channelId, data),

  remove: async (workspaceId: string, channelId: string): Promise<void> => {
    if (shouldUseHttpApi()) {
      await request<void>(itemPath(workspaceId, channelId), { method: HttpMethod.Delete })
      return
    }
    mockNotificationChannels.remove(workspaceId, channelId)
  },
}
