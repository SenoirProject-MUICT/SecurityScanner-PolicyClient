import { CircleAlert, CircleCheck, CircleMinus, LoaderCircle, OctagonX, ShieldQuestion } from 'lucide-react'
import { cn } from '@/libs/utils'
import { verdictLabels, type Verdict } from '@/libs/repositories/scanner'

const verdicts = {
  allow: { Icon: CircleCheck, tone: 'text-[var(--success-text)]' },
  review: { Icon: ShieldQuestion, tone: 'text-[var(--warning-text)]' },
  block: { Icon: OctagonX, tone: 'text-[var(--danger-text)]' },
  error: { Icon: CircleAlert, tone: 'text-[var(--danger-text)]' },
  scanning: { Icon: LoaderCircle, tone: 'text-[var(--info-text)]' },
  nothing_to_scan: { Icon: CircleMinus, tone: 'text-muted-foreground' },
} satisfies Record<Verdict, { Icon: typeof CircleCheck; tone: string }>

export function ScannerVerdict({ verdict, pill = false }: { verdict: Verdict; pill?: boolean }) {
  const { Icon, tone } = verdicts[verdict]
  return <span className={cn('inline-flex w-fit items-center gap-1.5 font-medium', tone, pill && 'rounded-full border border-current px-2 py-0.5 text-xs')}>
    <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', verdict === 'scanning' && 'motion-safe:animate-spin')} />{verdictLabels[verdict]}
  </span>
}
