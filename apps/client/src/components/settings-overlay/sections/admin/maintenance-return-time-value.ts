import i18n from '@/libs/i18n'

const tr = (key: string) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`settings:${key}`, { lng: i18n.language })

export type ReturnTimeDraft = { day?: Date; time: string }

const pad = (value: number) => String(value).padStart(2, '0')
export const formatTime = (hours: number, minutes: number) => `${pad(hours)}:${pad(minutes)}`

export function readReturnTime(iso?: string | null): ReturnTimeDraft {
  const day = iso ? new Date(iso) : undefined
  return day && !Number.isNaN(day.getTime()) ? { day, time: formatTime(day.getHours(), day.getMinutes()) } : { time: '' }
}

export function parseTime(value: string) {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return hours <= 23 && minutes <= 59 ? { hours, minutes } : null
}

export function resolveReturnTime(draft: ReturnTimeDraft, savedIso?: string | null) {
  const { day, time } = draft
  if (!day) return { iso: null }
  const parsed = parseTime(time)
  if (!parsed) return { iso: null, error: time ? tr('admin.returnTime.invalidRange') : tr('admin.returnTime.missingTime') }
  const { hours, minutes } = parsed
  // Keep the original instant if the displayed date/time hasn’t changed, including the second
  // occurrence of a repeated hour and any seconds not represented in the editor.
  if (savedIso) {
    const saved = new Date(savedIso)
    if (saved.toDateString() === day.toDateString() && saved.getHours() === hours && saved.getMinutes() === minutes) {
      return { iso: savedIso }
    }
  }
  const date = new Date(day)
  date.setHours(hours, minutes, 0, 0)
  if (date.getHours() !== hours || date.getMinutes() !== minutes || date.toDateString() !== day.toDateString()) {
    return { iso: null, error: tr('admin.returnTime.notLocal') }
  }
  return { iso: date.toISOString() }
}
