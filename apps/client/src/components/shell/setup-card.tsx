import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, ChevronUp, Clock, EyeOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Charter } from '@/components/shell/charter'
import { ChoiceOption, ChoiceView, HideButton } from '@/components/shell/card-parts'
import { SETUP_STEPS } from '@/components/shell/card-labels'
import { untilLabel } from '@/libs/shell-cards/snooze'
import type { SetupStage } from '@/libs/shell-cards/use-setup-guide'

export type SetupCardModel =
  | { kind: 'loading' }
  | { kind: 'step'; stage: 'policy' | 'team'; detail: string; /** Steps finished, of 3: the workspace, plus the policy and the team as they are found. */ done: 1 | 2 }
  | { kind: 'done'; play: boolean }

type Props = {
  model: SetupCardModel
  workspaceName: string
  onAction: (action: SetupStage | 'example' | 'github') => void
  onHide: (days: 2 | 7 | 0) => void
  onDone: () => void
  /** The card is drawn without its own frame inside a popover. */
  bare?: boolean
}

export function SetupCard({ model, workspaceName, onAction, onHide, onDone, bare }: Props) {
  const { t } = useTranslation()
  const [asking, setAsking] = useState(false)
  const [now] = useState(() => Date.now())
  const x = useRef<HTMLButtonElement>(null)
  const wasAsking = useRef(false)
  // Esc and "Keep it" return to the ×, the control that opened the question.
  useEffect(() => { if (wasAsking.current && !asking) x.current?.focus(); wasAsking.current = asking }, [asking])

  if (model.kind === 'loading') return <div className="shell-card shell-setup" aria-busy="true" role="status">
    <span className="sr-only">{t('shellCards.setup.loading')}</span>
    <div className="shell-setup-main" aria-hidden="true">
      <Skeleton className="shell-setup-skeleton-art" />
      <div><Skeleton className="h-3.5 w-30" /><Skeleton className="mt-2 h-3 w-24" /><Skeleton className="mt-2 h-2.5 w-14" /></div>
      <span />
    </div>
    <Skeleton className="mt-3 h-8 w-full" />
  </div>

  if (model.kind === 'done') return <aside className={`shell-card shell-setup is-done${bare ? ' is-bare' : ''}`} aria-label={t('shellCards.setup.aria', { name: workspaceName })}>
    <Charter stage="done" width={72} play={model.play} />
    <h4>{t('shellCards.setup.doneTitle', { name: workspaceName })}</h4>
    <p>{t('shellCards.setup.doneBody')}</p>
    <div className="shell-card-actions is-stacked">
      <Button className="w-full" onClick={onDone}>{t('shellCards.setup.done')}</Button>
      <button type="button" className="shell-card-link" onClick={() => onAction('github')}>{t('shellCards.setup.connectGithub')}</button>
    </div>
  </aside>

  const step = SETUP_STEPS[model.stage]
  if (asking) {
    const pick = (days: 2 | 7 | 0) => { setAsking(false); onHide(days) }
    return <ChoiceView label={t('shellCards.setup.hide')} title={t('shellCards.setup.hideTitle')} hint={t('shellCards.setup.hideHint')} onKeep={() => setAsking(false)}>
      <ChoiceOption first icon={<Clock aria-hidden="true" strokeWidth={1.75} />} label={t('shellCards.setup.twoDays')} hint={t('shellCards.setup.until', { date: untilLabel(now + 2 * 86_400_000, now) })} onClick={() => pick(2)} />
      <ChoiceOption icon={<CalendarDays aria-hidden="true" strokeWidth={1.75} />} label={t('shellCards.setup.week')} hint={t('shellCards.setup.until', { date: untilLabel(now + 7 * 86_400_000, now) })} onClick={() => pick(7)} />
      <ChoiceOption icon={<EyeOff aria-hidden="true" strokeWidth={1.75} />} label={t('shellCards.setup.never')} onClick={() => pick(0)} />
    </ChoiceView>
  }

  return <aside className={`shell-card shell-setup${bare ? ' is-bare' : ''}`} aria-label={t('shellCards.setup.aria', { name: workspaceName })}>
    <div className="shell-setup-main">
      <Charter stage={model.stage} width={46} />
      <div className="shell-card-copy">
        <h4>{t(step.title)}</h4>
        <p>{model.stage === 'team' ? model.detail : t('shellCards.setup.stepPolicyDetail')}</p>
        <span className="shell-card-count">{t('shellCards.setup.stepCount', { done: model.done })}</span>
      </div>
      <HideButton buttonRef={x} label={t('shellCards.setup.hide')} onClick={() => setAsking(true)} />
    </div>
    <div className={`shell-card-actions${step.link ? ' is-split' : ''}`}>
      <Button className={step.link ? '' : 'w-full'} onClick={() => onAction(model.stage)}>{t(step.action)}</Button>
      {step.link && <button type="button" className="shell-card-link" onClick={() => onAction('example')}>{t(step.link)}</button>}
    </div>
  </aside>
}

/** The folded 36 px row: the next step, how far along, and a way to open the card. */
export function SetupRow({ model, onOpen }: { model: SetupCardModel; onOpen: () => void }) {
  const { t } = useTranslation()
  if (model.kind === 'loading') return <Skeleton className="shell-card-row-skeleton" />
  const stage: SetupStage = model.kind === 'done' ? 'done' : model.stage
  const label = model.kind === 'done' ? t('shellCards.setup.finished') : t(SETUP_STEPS[model.stage].title)
  const count = model.kind === 'done' ? t('shellCards.setup.stepCountShort', { done: 3 }) : t('shellCards.setup.stepCountShort', { done: model.done })
  return <button type="button" className="shell-card-row is-setup" aria-expanded="false" aria-label={t('shellCards.setup.rowAria', { label, count })} onClick={onOpen}>
    <Charter stage={stage} width={18} />
    <span className="shell-card-row-title">{label}</span>
    <span className="shell-card-row-end">{count}</span>
    <ChevronUp aria-hidden="true" strokeWidth={1.75} />
  </button>
}
