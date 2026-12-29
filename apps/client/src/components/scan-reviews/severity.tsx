import { useTranslation } from 'react-i18next'
import { cn } from '@/libs/utils'
import type { ReviewSeverity } from '@/libs/scan-reviews/types'

const tone: Record<ReviewSeverity, string> = {
  info: 'text-[var(--info-text)]',
  low: 'text-muted-foreground',
  medium: 'text-[var(--warning-text)]',
  high: 'text-[var(--danger-text)]',
  critical: 'font-semibold text-[var(--danger-text)]',
}

/** Severity as a word in the meta line; the colour is a second cue, never the only one. */
const LABEL_KEYS = { info: 'securityReviews.severity.info', low: 'securityReviews.severity.low', medium: 'securityReviews.severity.medium', high: 'securityReviews.severity.high', critical: 'securityReviews.severity.critical' } as const

export function SeverityWord({ severity, suffix, className }: { severity: ReviewSeverity; suffix?: string; className?: string }) {
  const { t } = useTranslation('reviews')
  return <span className={cn('whitespace-nowrap', tone[severity], className)}>{t(LABEL_KEYS[severity])}{suffix}</span>
}
