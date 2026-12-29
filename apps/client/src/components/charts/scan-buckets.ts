import i18n from '@/libs/i18n'
import { dayStart, formatRangeWords, monthName, monthShortName, shortDay } from '@/libs/dates'
import { verdictLabels } from '@/libs/repositories/scanner'
import type { ChartColumn, ChartSeries } from './column-chart'

/** Field names as `ScanBucket` and `VerdictCounts` in the Overview API. */
export type BucketUnit = 'hour' | 'day' | 'week' | 'month'
export type VerdictCounts = { allow: number; review: number; block: number; error: number; nothing_to_scan: number }
export type ScanBucket = { start: string; end: string; hour: number | null; total: number; counts: VerdictCounts }

/** The results the charts draw. "Nothing to scan" is not one of them. */
const VERDICTS = ['allow', 'review', 'block', 'error'] as const

export function scanSeries(previous?: Partial<VerdictCounts>): ChartSeries[] {
  return VERDICTS.map((key) => ({ key, label: verdictLabels[key], tone: key, previous: previous?.[key] }))
}

// Bucket keys are calendar days in the viewer's zone already; libs/dates reads them as such and words them.
const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`

/** `now` decides which dates need their year. */
export function scanColumns(unit: BucketUnit, buckets: readonly (Pick<ScanBucket, 'start' | 'end' | 'hour'> & { counts: Record<string, number> })[], now = new Date()): ChartColumn[] {
  return buckets.map((bucket) => {
    const values = bucket.counts
    if (unit === 'hour') {
      const hour = bucket.hour ?? 0
      const label = (i18n.t as unknown as (key: string, options?: Record<string, unknown>) => string)('reviews:charts.hourRange', { from: clock(hour), to: clock(hour + 1), lng: i18n.language })
      return { key: `${bucket.start}:${hour}`, tick: clock(hour), label, tableLabel: clock(hour), values }
    }
    const start = dayStart(bucket.start)
    if (unit === 'month') {
      const month = monthName(start?.getMonth() ?? 0)
      const label = `${month} ${start?.getFullYear()}`
      return { key: bucket.start, tick: monthShortName(start?.getMonth() ?? 0), label, tableLabel: label, values }
    }
    const day = start ? shortDay(start, now) : bucket.start
    return { key: bucket.start, tick: day, label: unit === 'day' ? day : formatRangeWords(bucket.start, bucket.end, now), tableLabel: day, values }
  })
}
