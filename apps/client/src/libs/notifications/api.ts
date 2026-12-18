import { ApiRoute, HttpMethod, apiRequest, queryString } from '@/libs/api/client'
import type { FeedPage, NotificationPreferences, NotificationRepository, UnreadCount, WorkspaceRules } from './types'

export const apiNotificationRepository: NotificationRepository = {
  getPreferences: () => apiRequest<NotificationPreferences>(ApiRoute.me.notificationPreferences),
  putPreferences: ({ app, workspace }) => apiRequest<NotificationPreferences>(ApiRoute.me.notificationPreferences, { method: HttpMethod.Put, data: { app, workspace } }),
  getRules: (workspaceId) => apiRequest<WorkspaceRules>(ApiRoute.workspaces.notificationRules(workspaceId)),
  putRules: (workspaceId, rules) => apiRequest<WorkspaceRules>(ApiRoute.workspaces.notificationRules(workspaceId), { method: HttpMethod.Put, data: { rules } }),
  list(filters, limit, cursor) {
    const params: Record<string, string> = { limit: String(limit) }
    if (cursor) params.cursor = cursor
    if (filters.unread) params.unread = 'true'
    if (filters.category) params.category = filters.category
    if (filters.workspaceId) params.workspaceId = filters.workspaceId
    return apiRequest<FeedPage>(`${ApiRoute.me.notifications}?${queryString(params)}`)
  },
  count: () => apiRequest<UnreadCount>(ApiRoute.me.notificationsCount),
  async markOne(id, read) {
    await apiRequest(ApiRoute.me.notification(id), { method: HttpMethod.Patch, data: { read } })
  },
  async markMany(ids, read) {
    await apiRequest(ApiRoute.me.notificationsMarkRead, { method: HttpMethod.Post, data: { ids, read } })
  },
  async markAll(input) {
    const result = await apiRequest<{ updated: number }>(ApiRoute.me.notificationsMarkAllRead, { method: HttpMethod.Post, data: input })
    return result.updated
  },
}
