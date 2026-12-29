import type { AxiosRequestConfig } from 'axios'
import { apiRequest, HttpMethod } from '@/libs/api/client'
import { mergeAnnouncementLists } from './selection'
import type { Announcement, AnnouncementInput, AnnouncementList, Confirmations, CurrentAnnouncements } from './types'

const mockMode = import.meta.env.VITE_DATA_MODE === 'mock'

// The standard mock app stays offline. Announcement specs opt into same-origin HTTP fixtures.
export function hasAnnouncementFeed() {
  return !mockMode || sessionStorage.getItem('e2e-announcement-api') === '1'
}
function request<T>(path: string, config: AxiosRequestConfig) {
  return apiRequest<T>(path, mockMode ? { ...config, baseURL: '/api/v1' } : config)
}

const me = '/me/announcements'
const workspace = (id: string) => `/workspaces/${encodeURIComponent(id)}/announcements`
const detail = (base: string, id: string) => `${base}/${encodeURIComponent(id)}`

export const announcementKeys = {
  current: (workspaceId: string) => ['announcements', 'current', workspaceId] as const,
  list: (workspaceId: string) => ['announcements', 'list', workspaceId] as const,
  detail: (id: string) => ['announcements', 'detail', id] as const,
  confirmations: (workspaceId: string, id: string, version: number) => ['announcements', 'confirmations', workspaceId, id, version] as const,
}

export const announcements = {
  current: (id: string, signal?: AbortSignal) => request<CurrentAnnouncements>(me, { params: { workspaceId: id }, signal, timeout: 5000 }),
  read: (id: string, signal?: AbortSignal) => request<Announcement>(detail(me, id), { signal }),
  acknowledge: ({ id, version }: Announcement) =>
    request<{ version: number; acknowledgedAt?: string }>(detail(me, id) + '/acknowledge', { method: HttpMethod.Post, data: { version } }),
  list: async (id: string, signal?: AbortSignal) => {
    const [live, history] = await Promise.all([
      request<AnnouncementList>(workspace(id), { signal, params: { limit: 200, includeEnded: false } }),
      request<AnnouncementList>(workspace(id), { signal, params: { limit: 200 } }),
    ])
    return mergeAnnouncementLists(live, history)
  },
  create: (workspaceId: string, data: AnnouncementInput) =>
    request<Announcement>(workspace(workspaceId), { method: HttpMethod.Post, data }),
  update: (workspaceId: string, id: string, data: AnnouncementInput) =>
    request<Announcement>(detail(workspace(workspaceId), id), { method: HttpMethod.Patch, data }),
  end: (workspaceId: string, id: string) =>
    request<Announcement>(detail(workspace(workspaceId), id) + '/end', { method: HttpMethod.Post }),
  delete: (workspaceId: string, id: string) =>
    request<void>(detail(workspace(workspaceId), id), { method: HttpMethod.Delete }),
  confirmations: (workspaceId: string, id: string, signal?: AbortSignal) =>
    request<Confirmations>(detail(workspace(workspaceId), id) + '/confirmations', { signal }),
}
