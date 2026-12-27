/**
 * Audit-log view over the shared calendar-day rules in `libs/dates`.
 * Keeps the audit log's narrower `RangeKey` type and exact existing behavior.
 */
export {
  dayHeading,
  dayStart,
  dayText,
  formatClock,
  formatExact,
  localDayKey,
  rangeBounds,
  rangeError,
  shortDay,
  zoneName,
} from '../dates/index.ts'

export type RangeKey = 'any' | 'today' | '7d' | '30d' | 'custom'
