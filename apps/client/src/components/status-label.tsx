import {
  Ban, CalendarClock, CircleAlert, CircleCheck, CircleMinus, GitMerge, GitPullRequest, Hourglass,
  LoaderCircle, Lock, OctagonX, Pencil, TriangleAlert, type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/libs/utils'

const STATUSES = {
  on: [CircleCheck, 'ok'],
  wait: [Hourglass, 'warn'],
  attn: [TriangleAlert, 'warn'],
  bad: [OctagonX, 'bad'],
  err: [CircleAlert, 'bad'],
  off: [CircleMinus, 'muted'],
  no: [Ban, 'muted'],
  lock: [Lock, 'muted'],
  draft: [Pencil, 'muted'],
  later: [CalendarClock, 'info'],
  run: [LoaderCircle, 'info'],
  merged: [GitMerge, 'muted'],
  open: [GitPullRequest, 'ok'],
  first: [Hourglass, 'info'],
} as const satisfies Record<string, readonly [LucideIcon, 'ok' | 'warn' | 'bad' | 'info' | 'muted']>

export type StatusKind = keyof typeof STATUSES

const WORD_TONES = {
  ok: 'text-[var(--success-text)]',
  warn: 'text-[var(--warning-text)]',
  bad: 'text-[var(--danger-text)]',
  info: 'text-[var(--text-secondary)]',
  muted: 'text-[var(--text-secondary)]',
}
const ICON_TONES = { ...WORD_TONES, info: 'text-[var(--info-text)]', muted: 'text-[var(--text-muted)]' }

/** An icon and a short word. The caller gives the word; a scan result uses `ScannerVerdict`. */
export function StatusLabel({ kind, children, className }: { kind: StatusKind; children: ReactNode; className?: string }) {
  const [Icon, tone] = STATUSES[kind]
  return <span className={cn('inline-flex w-fit items-center gap-1.5', WORD_TONES[tone], className)}>
    <Icon aria-hidden="true" className={cn('size-4 shrink-0', ICON_TONES[tone], kind === 'run' && 'motion-safe:animate-spin')} />
    {children}
  </span>
}
