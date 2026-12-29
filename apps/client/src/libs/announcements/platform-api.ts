import type { AxiosRequestConfig } from 'axios'
import { apiRequest, HttpMethod } from '@/libs/api/client'
import { isLocalMockPlatform } from '@/libs/platform'
import { mergeAnnouncementLists } from './selection'
import { platformAnnouncementMock } from './platform-mock'
import type { Announcement, AnnouncementInput, AnnouncementList } from './types'

const mockMode = import.meta.env.VITE_DATA_MODE === 'mock'

function request<T>(path: string, config: AxiosRequestConfig) {
  return apiRequest<T>(path, mockMode ? { ...config, baseURL: '/api/v1' } : config)
}

const base = '/platform/announcements'
const detail = (id: string) => `${base}/${encodeURIComponent(id)}`
const usesLocalMock = () => isLocalMockPlatform()

export type PlatformAnnouncementConfirmations = {
  announcementId: string
  version: number
  level: 'normal' | 'important'
  confirmedCount: number
  totalUsers: number
}

export const platformAnnouncementKeys = {
  list: () => ['announcements', 'platform', 'list'] as const,
  confirmations: (id: string, version: number) => ['announcements', 'platform', 'confirmations', id, version] as const,
}

/** Server-wide announcements managed by the platform owner (KAN-122 B3 / KAN-145 F4). */
export const platformAnnouncements = {
  list: async (signal?: AbortSignal): Promise<AnnouncementList> => {
    if (usesLocalMock()) return platformAnnouncementMock.list()
    const [live, history] = await Promise.all([
      request<AnnouncementList>(base, { signal, params: { limit: 200, includeEnded: false } }),
      request<AnnouncementList>(base, { signal, params: { limit: 200 } }),
    ])
    return mergeAnnouncementLists(live, history)
  },
  create: (data: AnnouncementInput): Promise<Announcement> =>
    usesLocalMock()
      ? Promise.resolve(platformAnnouncementMock.create(data))
      : request<Announcement>(base, { method: HttpMethod.Post, data }),
  update: (id: string, data: AnnouncementInput): Promise<Announcement> =>
    usesLocalMock()
      ? Promise.resolve(platformAnnouncementMock.update(id, data))
      : request<Announcement>(detail(id), { method: HttpMethod.Patch, data }),
  end: (id: string): Promise<Announcement> =>
    usesLocalMock()
      ? Promise.resolve(platformAnnouncementMock.end(id))
      : request<Announcement>(detail(id) + '/end', { method: HttpMethod.Post }),
  delete: (id: string): Promise<void> =>
    usesLocalMock()
      ? Promise.resolve(platformAnnouncementMock.delete(id))
      : request<void>(detail(id), { method: HttpMethod.Delete }),
  confirmations: (id: string, signal?: AbortSignal): Promise<PlatformAnnouncementConfirmations> =>
    usesLocalMock()
      ? Promise.resolve(platformAnnouncementMock.confirmations(id))
      : request<PlatformAnnouncementConfirmations>(detail(id) + '/confirmations', { signal }),
}
