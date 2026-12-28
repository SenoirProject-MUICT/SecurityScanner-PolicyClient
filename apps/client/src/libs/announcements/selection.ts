import type { Announcement } from './types'

export function selectAnnouncements(items: readonly Announcement[], now: number) {
  const active = items.filter((item) => item.state === 'active' && Date.parse(item.endsAt) > now)
  active.sort((left, right) =>
    Number(right.scope === 'platform') - Number(left.scope === 'platform')
    || Date.parse(right.startsAt) - Date.parse(left.startsAt)
    || left.id.localeCompare(right.id))
  return {
    line: active.find((item) => item.level === 'important'),
    note: active.find((item) => item.level === 'normal' && item.needsAcknowledgement),
    next: active.find((item) => item.level === 'important' && item.needsAcknowledgement),
  }
}

export function announcementLink(value: string | null) {
  if (!value?.startsWith('https://') || /[\s\\]/.test(value)) return null
  try {
    const url = new URL(value)
    return url.hostname && !url.username && !url.password ? value : null
  } catch {
    return null
  }
}
