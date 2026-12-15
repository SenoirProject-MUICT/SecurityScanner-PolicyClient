/**
 * Pure per-day grouping for the Overview "Policy changes" chart.
 *
 * Activity events carry a type (added, removed, draft, scheduled). The chart shows them as the
 * policy status categories people already know from "Where your policies stand": an added policy
 * is active, a removed one is inactive, and drafts/scheduled stay own categories.
 * Kept free of React and app imports so it can be unit tested directly.
 */

export type ActivityCategory = 'active' | 'draft' | 'scheduled' | 'inactive'
export const ACTIVITY_CATEGORIES: readonly ActivityCategory[] = ['active', 'draft', 'scheduled', 'inactive']
export const CATEGORY_LABELS: Record<ActivityCategory, string> = {
  active: 'Active',
  draft: 'Draft',
  scheduled: 'Scheduled',
  inactive: 'Inactive',
}

const CATEGORY_FOR_TYPE: Record<string, ActivityCategory> = {
  added: 'active',
  draft: 'draft',
  scheduled: 'scheduled',
  removed: 'inactive',
}

export type ActivityEventLike = { type: string; occurredAt: string }
export type ActivityCounts = Record<ActivityCategory, number>

export type ActivityDay = {
  /** Local calendar day, YYYY-MM-DD. */
  key: string
  /** Short weekday, e.g. "Mon". */
  weekdayShort: string
  /** Tick label: weekday for 7 days, "8 Dec" for longer periods. */
  axisLabel: string
  /** Full label used in tooltips and announcements, e.g. "Mon 8 Dec". */
  fullLabel: string
  counts: ActivityCounts
  total: number
  /** Screen-reader name, e.g. "Mon 8 Dec: 5 changes: 2 active, 1 draft, 2 inactive". */
  accessibleLabel: string
}

export type ActivityModel = {
  rangeDays: number
  days: ActivityDay[]
  totals: ActivityCounts
  total: number
  previousTotal: number
  delta: number
  busiest: ActivityDay | null
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function emptyCounts(): ActivityCounts {
  return { active: 0, draft: 0, scheduled: 0, inactive: 0 }
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function addDays(date: Date, days: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

export function activityCategoryForType(type: string): ActivityCategory | null {
  return CATEGORY_FOR_TYPE[type] ?? null
}

function accessibleLabel(fullLabel: string, counts: ActivityCounts, total: number) {
  if (total === 0) return `${fullLabel}: 0 changes`
  const parts = ACTIVITY_CATEGORIES.filter((category) => counts[category] > 0)
    .map((category) => `${counts[category]} ${CATEGORY_LABELS[category].toLowerCase()}`)
  return `${fullLabel}: ${total} ${total === 1 ? 'change' : 'changes'}: ${parts.join(', ')}`
}

export function buildActivityModel(
  events: readonly ActivityEventLike[],
  { rangeDays, now = new Date() }: { rangeDays: number; now?: Date },
): ActivityModel {
  const dayCount = Math.max(1, Math.floor(rangeDays))
  const today = startOfDay(now)
  const start = addDays(today, -(dayCount - 1))
  const previousStartKey = localDateKey(addDays(start, -dayCount))
  const startKey = localDateKey(start)
  const todayKey = localDateKey(today)

  const countsByDay = new Map<string, ActivityCounts>()
  const dayKeys = new Map<string, Date>()
  for (let index = 0; index < dayCount; index += 1) {
    const date = addDays(start, index)
    const key = localDateKey(date)
    countsByDay.set(key, emptyCounts())
    dayKeys.set(key, date)
  }

  let previousTotal = 0
  for (const event of events) {
    const category = activityCategoryForType(event.type)
    if (!category) continue
    const occurred = new Date(event.occurredAt)
    if (Number.isNaN(occurred.getTime())) continue
    const key = localDateKey(occurred)
    const dayCounts = countsByDay.get(key)
    if (dayCounts) {
      dayCounts[category] += 1
      continue
    }
    if (key >= previousStartKey && key < startKey && key <= todayKey) previousTotal += 1
  }

  const totals = emptyCounts()
  let total = 0
  let busiest: ActivityDay | null = null
  const days: ActivityDay[] = []
  for (let index = 0; index < dayCount; index += 1) {
    const date = addDays(start, index)
    const key = localDateKey(date)
    const counts = countsByDay.get(key)!
    const dayTotal = ACTIVITY_CATEGORIES.reduce((sum, category) => sum + counts[category], 0)
    const weekdayShort = WEEKDAYS[date.getDay()]
    const dayMonth = `${date.getDate()} ${MONTHS[date.getMonth()]}`
    const fullLabel = `${weekdayShort} ${dayMonth}`
    const day: ActivityDay = {
      key,
      weekdayShort,
      axisLabel: dayCount <= 7 ? weekdayShort : dayMonth,
      fullLabel,
      counts,
      total: dayTotal,
      accessibleLabel: accessibleLabel(fullLabel, counts, dayTotal),
    }
    days.push(day)
    for (const category of ACTIVITY_CATEGORIES) totals[category] += counts[category]
    total += dayTotal
    if (dayTotal > 0 && (!busiest || dayTotal > busiest.total)) busiest = day
  }

  return { rangeDays: dayCount, days, totals, total, previousTotal, delta: total - previousTotal, busiest }
}
