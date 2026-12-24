import { cn } from '@/libs/utils'
import { severityLabel } from '@/libs/scan-reviews/format'
import type { ReviewSeverity } from '@/libs/scan-reviews/types'

const tone: Record<ReviewSeverity, string> = {
  info: 'text-[var(--info-text)]',
  low: 'text-muted-foreground',
  medium: 'text-[var(--warning-text)]',
  high: 'text-[var(--danger-text)]',
  critical: 'font-semibold text-[var(--danger-text)]',
}

/** Severity as a word in the meta line; the colour is a second cue, never the only one. */
export function SeverityWord({ severity, suffix, className }: { severity: ReviewSeverity; suffix?: string; className?: string }) {
  return <span className={cn('whitespace-nowrap', tone[severity], className)}>{severityLabel[severity]}{suffix}</span>
}
