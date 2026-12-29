export type AnnouncementLevel = 'normal' | 'important'
export type AnnouncementState = 'scheduled' | 'active' | 'ended'

export type Announcement = {
  id: string
  scope: 'workspace' | 'platform'
  workspaceId: string | null
  level: AnnouncementLevel
  headline: string
  details: string
  linkUrl: string | null
  startsAt: string
  endsAt: string
  endedAt: string | null
  state: AnnouncementState
  version: number
  createdByName: string
  needsAcknowledgement: boolean
  acknowledgedAt?: string | null
  channelIds?: string[]
}

export type AnnouncementInput = Pick<Announcement, 'level' | 'headline' | 'details' | 'linkUrl' | 'endsAt'> & {
  startsAt: string | null
  requireReconfirm?: boolean
  channelIds?: string[]
}

export type AnnouncementList = { items: Announcement[]; canManage: boolean }
export type CurrentAnnouncements = Pick<AnnouncementList, 'items'>
export type Confirmations = {
  confirmedCount: number
  totalMembers: number
  confirmed: { userId: string; displayName: string; acknowledgedAt: string }[]
  unconfirmed: { userId: string; displayName: string }[]
}
