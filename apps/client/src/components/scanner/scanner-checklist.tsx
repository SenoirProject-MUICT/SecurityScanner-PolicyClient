import { CheckCircle2, CircleDashed, CircleX, MinusCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { problemActions, problemText, stepLabels, stepStateLabels } from './scanner-copy'
import type { ScannerConnectionStep, ScannerStepState } from '@/libs/scanner'
import { cn } from '@/libs/utils'

const icons: Record<ScannerStepState, { Icon: typeof CheckCircle2; tone: string }> = {
  passed: { Icon: CheckCircle2, tone: 'text-[var(--success-text)]' },
  failed: { Icon: CircleX, tone: 'text-[var(--danger-text)]' },
  pending: { Icon: CircleDashed, tone: 'text-[var(--info-text)]' },
  skipped: { Icon: MinusCircle, tone: 'text-muted-foreground' },
}

const plain = (text: string) => text.toLowerCase().replace(/[.\s]+$/, '')
const sameAsLabel = (step: ScannerConnectionStep) => plain(step.detail) === plain(stepLabels[step.key] ?? '')

/** The result of Test connection, one row per step. The state is written out, never only coloured. */
import { useTranslation } from 'react-i18next'

export function ScannerChecklist({ steps }: { steps: ScannerConnectionStep[] }) {
  const { t } = useTranslation('reviews')
  return <ul aria-label={t('scanner.checklist.aria')} className="divide-y divide-[var(--border-subtle)]">
    {steps.map((step) => {
      const { Icon, tone } = icons[step.state]
      const actions = step.problem ? problemActions(step.problem) : []
      return <li key={step.key} className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 py-3">
        <Icon aria-hidden="true" className={cn('mt-0.5 size-5', tone)} />
        <div className="min-w-0">
          <p className="flex flex-wrap items-baseline gap-x-2 font-medium"><span>{stepLabels[step.key] ?? step.key}</span><span className="text-xs font-normal text-muted-foreground">{stepStateLabels[step.state]}</span></p>
          {step.state !== 'passed' && <p className="mt-0.5 max-w-[68ch] text-muted-foreground [overflow-wrap:anywhere]">{step.problem ? problemText(step.problem) : step.detail}</p>}
          {step.state === 'passed' && !sameAsLabel(step) && <p className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{step.detail}</p>}
          {actions.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{actions.map((action, index) =>
            <Button key={action.key} size="sm" variant={index === 0 ? 'default' : 'outline'} className="max-sm:h-11" nativeButton={false} render={<a role="link" href={action.href} target="_blank" rel="noreferrer" />}>{action.label}</Button>)}
          </div>}
        </div>
      </li>
    })}
  </ul>
}
