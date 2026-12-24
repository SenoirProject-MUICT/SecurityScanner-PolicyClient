export type NotificationCategory = 'app' | 'workspace' | 'account'

export type AppNotification = {
  id: string
  category: NotificationCategory
  type: string
  title: string
  body: string | null
  /** An app-relative path; run it through resolveLink() before navigating. */
  link: string | null
  /** Extra facts the server attaches to some types, such as the review a notification is about. */
  data?: Record<string, unknown>
  workspace: { id: string; name: string } | null
  createdAt: string
  readAt: string | null
}

export type FeedFilters = { unread?: boolean; category?: NotificationCategory; workspaceId?: string }
export type FeedPage = { items: AppNotification[]; nextCursor: string | null }
export type UnreadCount = { count: number; newestAt: string | null }
export type MarkAllInput = { upTo: string; category?: NotificationCategory; workspaceId?: string }

/** The two switches a person can change; Account & security is always on. */
export type PreferencesInput = { app: boolean; workspace: boolean }
export type NotificationPreferences = PreferencesInput & { account: true; lockedCategories: Array<'account'> }

export type RuleRole = 'owner' | 'security_admin' | 'reviewer'
export type RuleInput = { type: string; enabled: boolean; roles: RuleRole[] }
export type WorkspaceRule = RuleInput & { allowedRoles: RuleRole[]; defaultRoles: RuleRole[] }
export type WorkspaceRules = { canManage: boolean; rules: WorkspaceRule[] }

/** What the screens use; the API and the mock mode both implement it. */
export type NotificationRepository = {
  getPreferences(): Promise<NotificationPreferences>
  putPreferences(input: PreferencesInput): Promise<NotificationPreferences>
  getRules(workspaceId: string): Promise<WorkspaceRules>
  putRules(workspaceId: string, rules: RuleInput[]): Promise<WorkspaceRules>
  list(filters: FeedFilters, limit: number, cursor?: string): Promise<FeedPage>
  count(): Promise<UnreadCount>
  markOne(id: string, read: boolean): Promise<void>
  markMany(ids: string[], read: boolean): Promise<void>
  markAll(input: MarkAllInput): Promise<number>
}
