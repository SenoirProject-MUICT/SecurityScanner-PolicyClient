export type NotificationCategory = 'app' | 'workspace' | 'account'

export type AppNotification = {
  id: string
  category: NotificationCategory
  type: string
  title: string
  body: string | null
  /** An app-relative path; run it through resolveLink() before navigating. */
  link: string | null
  workspace: { id: string; name: string } | null
  createdAt: string
  readAt: string | null
}

export type FeedFilters = { unread?: boolean; category?: NotificationCategory; workspaceId?: string }
export type FeedPage = { items: AppNotification[]; nextCursor: string | null }
export type UnreadCount = { count: number; newestAt: string | null }
export type MarkAllInput = { upTo: string; category?: NotificationCategory; workspaceId?: string }

/** What the screens use; the API and the mock mode both implement it. */
export type NotificationRepository = {
  list(filters: FeedFilters, limit: number, cursor?: string): Promise<FeedPage>
  count(): Promise<UnreadCount>
  markOne(id: string, read: boolean): Promise<void>
  markMany(ids: string[], read: boolean): Promise<void>
  markAll(input: MarkAllInput): Promise<number>
}
