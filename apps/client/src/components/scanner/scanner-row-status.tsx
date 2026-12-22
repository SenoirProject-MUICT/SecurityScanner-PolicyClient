import { rowStatus, type ScannerTone } from './scanner-copy'
import type { RepositoryScannerStatus } from '@/libs/scanner'
import { cn } from '@/libs/utils'

const tones: Record<ScannerTone, string> = {
  ok: 'text-[var(--success-text)]',
  attention: 'text-[var(--warning-text)]',
  waiting: 'text-[var(--info-text)]',
  none: 'text-muted-foreground',
}

/** One line of text on a repository row. Colour only repeats what the words already say. */
export function ScannerRowStatus({ status }: { status: RepositoryScannerStatus | null }) {
  if (!status) return null
  const { label, tone } = rowStatus(status)
  return <span className={cn('block truncate text-xs font-medium', tones[tone])}>{label}</span>
}
