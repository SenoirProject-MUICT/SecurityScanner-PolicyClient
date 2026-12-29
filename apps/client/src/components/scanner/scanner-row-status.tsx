import { useTranslation } from 'react-i18next'
import { rowStatus, type ScannerTone } from './scanner-copy'
import type { ScannerRowState } from '@/libs/scanner/hooks'
import { cn } from '@/libs/utils'

const tones: Record<ScannerTone, string> = {
  ok: 'text-[var(--success-text)]',
  attention: 'text-[var(--warning-text)]',
  waiting: 'text-[var(--info-text)]',
  none: 'text-muted-foreground',
}

/** One line of text on a repository row. Colour only repeats what the words already say. */
export function ScannerRowStatus({ status }: { status: ScannerRowState }) {
  const { t } = useTranslation('reviews')
  const { label, tone } = rowStatus(status, t)
  return <span className={cn('block truncate text-xs font-medium', tones[tone])}>{label}</span>
}
