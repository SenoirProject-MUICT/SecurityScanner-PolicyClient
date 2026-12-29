import i18n from '../../libs/i18n/index.ts'
import { formatCount } from '../../libs/format/index.ts'

const QUANTITY_KEYS: Record<string, { one: string; other: string }> = {
  scan: { one: 'scanTrends.quantity.scanOne', other: 'scanTrends.quantity.scanOther' },
  finding: { one: 'scanTrends.quantity.findingOne', other: 'scanTrends.quantity.findingOther' },
  review: { one: 'scanTrends.quantity.reviewOne', other: 'scanTrends.quantity.reviewOther' },
  day: { one: 'scanTrends.quantity.dayOne', other: 'scanTrends.quantity.dayOther' },
  hour: { one: 'scanTrends.quantity.hourOne', other: 'scanTrends.quantity.hourOther' },
  minute: { one: 'scanTrends.quantity.minuteOne', other: 'scanTrends.quantity.minuteOther' },
  second: { one: 'scanTrends.quantity.secondOne', other: 'scanTrends.quantity.secondOther' },
}

/**
 * A count and its unit in the active language. English picks its singular or plural wording from
 * the numeric count, then fills in the formatted number; Thai uses the same form for both.
 */
export const quantity = (count: number, word: string) => {
  const keys = QUANTITY_KEYS[word]
  if (!keys) return `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`
  const key = count === 1 ? keys.one : keys.other
  return (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:${key}`, { count: formatCount(count), lng: i18n.language })
}
