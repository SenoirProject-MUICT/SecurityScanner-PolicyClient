import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'

dayjs.extend(relativeTime)

export function formatRelative(timestamp: string) { return dayjs(timestamp).fromNow() }
/** The date to put on data that is no longer current: a time for today, otherwise the day. */
export function formatAsOf(timestamp: string) {
  const date = dayjs(timestamp)
  return date.format(date.isSame(dayjs(), 'day') ? 'h:mm A' : date.isSame(dayjs(), 'year') ? 'MMM D' : 'MMM D, YYYY')
}
export function shortSha(sha: string) { return sha.slice(0, 7) }
export function formatDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes < 1) return `${seconds}s`
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
