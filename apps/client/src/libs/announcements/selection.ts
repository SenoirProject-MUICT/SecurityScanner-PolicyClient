import { compareText } from '../format/sort.ts'
import type { Announcement, AnnouncementList } from './types'

/** Live and scheduled items keep their place; the bounded history adds ended items once. */
export function mergeAnnouncementLists(live: AnnouncementList, history: AnnouncementList): AnnouncementList {
  const byId = new Map(live.items.map((item) => [item.id, item]))
  for (const item of history.items) {
    if (!byId.has(item.id)) byId.set(item.id, item)
  }
  return { items: [...byId.values()], canManage: live.canManage }
}

function activeAnnouncements(items: readonly Announcement[], now: number) {
  const active = items.filter((item) => item.state === 'active' && Date.parse(item.startsAt) <= now && Date.parse(item.endsAt) > now)
  active.sort((left, right) =>
    Number(right.scope === 'platform') - Number(left.scope === 'platform')
    || Date.parse(right.startsAt) - Date.parse(left.startsAt)
    || compareText(left.id, right.id))
  return active
}

/** The active important announcements in the order they appear to a reader (platform first). */
export function importantAnnouncements(items: readonly Announcement[], now: number) {
  return activeAnnouncements(items, now).filter((item) => item.level === 'important')
}

export function selectAnnouncements(items: readonly Announcement[], now: number) {
  const active = activeAnnouncements(items, now)
  return {
    line: active.find((item) => item.level === 'important'),
    note: active.find((item) => item.level === 'normal' && item.needsAcknowledgement),
    next: active.find((item) => item.level === 'important' && item.needsAcknowledgement),
  }
}

export function announcementLink(value: string | null) {
  if (!value?.startsWith('https://') || /[\s\\]/.test(value) || Array.from(value).some((character) => character < ' ' || character === '\u007f')) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function announcementSource(item: Pick<Announcement, 'scope' | 'createdByName'>) {
  return `${item.createdByName}, ${item.scope === 'platform' ? 'platform owner' : 'owner'}`
}
