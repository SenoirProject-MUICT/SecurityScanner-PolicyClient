export type ChannelProvider = 'slack' | 'discord'
export type ChannelStatus = 'active' | 'broken'
export type DeliveryStatus = 'sent' | 'failed'

export const DEFAULT_ENABLED_EVENTS = [
  'workspace.scan_blocked',
  'workspace.scan_review_assigned',
  'workspace.scan_review_overdue',
  'workspace.policy_published',
  'workspace.policy_deactivated',
  'workspace.policy_ending_soon',
  'workspace.github_connection_lost',
  'app.announcement',
] as const

export const OFF_BY_DEFAULT_EVENTS = [
  'workspace.policy_changed',
  'workspace.policy_waiting_approval',
] as const

export const ALL_CHANNEL_EVENTS = [
  ...DEFAULT_ENABLED_EVENTS,
  ...OFF_BY_DEFAULT_EVENTS,
] as const

export type ChannelEventKey = (typeof ALL_CHANNEL_EVENTS)[number]

export type ChannelEventOption = {
  key: string
  defaultEnabled: boolean
}

export type NotificationChannel = {
  id: string
  workspaceId: string
  provider: ChannelProvider
  label: string
  webhookHint: string
  status: ChannelStatus
  paused: boolean
  hideNames: boolean
  enabledEvents: string[]
  secretReadable: boolean
  lastTestAt: string | null
  lastTestStatus: DeliveryStatus | null
  lastTestError: string | null
  lastDeliveryAt: string | null
  lastDeliveryStatus: DeliveryStatus | null
  lastDeliveryError: string | null
  brokenReason: string | null
  brokenAt: string | null
  revision: number
  createdAt: string
  updatedAt: string
}

export type NotificationChannelList = {
  items: NotificationChannel[]
  limit: number
  canManage: boolean
  eventOptions: ChannelEventOption[]
}

export type ChannelTestCandidateInput = {
  provider: ChannelProvider
  webhookUrl: string
  label?: string
  hideNames?: boolean
}

export type ChannelCreateInput = {
  provider: ChannelProvider
  label: string
  webhookUrl: string
  testToken: string
  hideNames: boolean
  enabledEvents: string[]
}

export type ChannelUpdateInput = {
  label?: string
  hideNames?: boolean
  enabledEvents?: string[]
  expectedRevision?: number
}

export type ChannelWebhookReplaceInput = {
  webhookUrl: string
  testToken: string
  expectedRevision?: number
}

export type ChannelTestResult = {
  ok: boolean
  status: DeliveryStatus
  testedAt: string
  webhookHint: string
  errorCode: string | null
  errorDetail: string | null
  permanent: boolean
  testToken: string | null
  channel: NotificationChannel | null
}
