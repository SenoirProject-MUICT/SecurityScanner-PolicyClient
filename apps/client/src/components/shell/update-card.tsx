import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronUp, CircleAlert, Clock, EyeOff, LoaderCircle, TriangleAlert, ArrowUpCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ChoiceOption, ChoiceView, HideButton } from '@/components/shell/card-parts'
import { updateRowLabel } from '@/components/shell/card-labels'
import type { useUpdateCard, UpdateCardKind } from '@/libs/shell-cards/use-update-card'

type Model = ReturnType<typeof useUpdateCard> & { kind: UpdateCardKind }

/** "1.4.0" with the first digit that changed drawn in green. */
function Version({ version, current }: { version: string; current: string }) {
  const next = version.split('.')
  const old = current.split('.')
  const changed = next.findIndex((part, index) => part !== old[index])
  return <span className="shell-ticket-version">{next.map((part, index) => <span key={index}>{index > 0 && '.'}{index === changed ? <span className="bump">{part}</span> : part}</span>)}</span>
}

function stepOf(progress: Model['progress']) {
  if (!progress) return null
  const index = Math.max(0, progress.steps.findIndex((step) => step.state === 'running'))
  const total = progress.steps.length
  return total ? { number: Math.min(index + 1, total), total, label: progress.steps[index]?.label ?? '' } : null
}

type Props = { model: Model; onOpenDialog: () => void; onRemind: () => void; onSkip: () => void; bare?: boolean }

export function UpdateCard({ model, onOpenDialog, onRemind, onSkip, bare }: Props) {
  const { t } = useTranslation()
  const [asking, setAsking] = useState(false)
  const x = useRef<HTMLButtonElement>(null)
  const wasAsking = useRef(false)
  useEffect(() => { if (wasAsking.current && !asking) x.current?.focus(); wasAsking.current = asking }, [asking])
  const { kind, version, current } = model
  const hideable = kind === 'available' || kind === 'blocked'
  // An update that starts or fails elsewhere makes the card unhideable: drop the question so the job status shows.
  if (asking && !hideable) setAsking(false)

  if (asking && hideable) return <ChoiceView label={t('shellCards.update.hide')} title={t('shellCards.update.hideTitle')} hint={t('shellCards.update.hideHint')} onKeep={() => setAsking(false)}>
    <ChoiceOption first icon={<Clock aria-hidden="true" strokeWidth={1.75} />} label={t('shellCards.update.remind')} onClick={() => { setAsking(false); onRemind() }} />
    <ChoiceOption icon={<EyeOff aria-hidden="true" strokeWidth={1.75} />} label={t('shellCards.update.skip', { version })} hint={t('shellCards.update.skipHint')} onClick={() => { setAsking(false); onSkip() }} />
  </ChoiceView>

  const danger = kind === 'rollback'
  const step = stepOf(model.progress)
  const restarting = kind === 'running' && model.jobState === 'restarting'
  const heading = kind === 'running' ? (restarting ? t('shellCards.update.restarting') : t('shellCards.update.updatingTo', { version }))
    : kind === 'failed' ? t('shellCards.update.didntFinish')
    : kind === 'rollback' ? t('shellCards.update.needsHelp')
    : kind === 'blocked' ? t('shellCards.update.manual', { version })
    : <><Version version={version} current={current} />{t('shellCards.update.isOutSuffix')}</>
  const detail = kind === 'running' ? (restarting ? t('shellCards.update.backSoon') : step?.label ? `${step.label}…` : t('shellCards.update.starting'))
    : kind === 'failed' ? t('shellCards.update.stillOn', { current })
    : kind === 'rollback' ? t('shellCards.update.rollbackBody')
    : kind === 'blocked' ? (model.info?.blockedReason ?? t('shellCards.update.fallbackReason'))
    : model.needsDatabase ? t('shellCards.update.dbNeeded')
    : t('shellCards.update.ready')
  const glyph = kind === 'running' ? <LoaderCircle className="is-spinning" aria-hidden="true" strokeWidth={1.75} />
    : kind === 'failed' || kind === 'rollback' ? <CircleAlert aria-hidden="true" strokeWidth={1.75} />
    : null

  return <aside className={`shell-card shell-ticket${danger ? ' is-danger' : ''}${bare ? ' is-bare' : ''}`} aria-label={t('shellCards.update.newVersionAria')}>
    <div className="shell-ticket-main">
      <div className="shell-ticket-head">
        {glyph && <span className={`shell-ticket-glyph${kind === 'running' ? '' : ' is-alert'}`}>{glyph}</span>}
        <h4>{heading}</h4>
        {hideable && <HideButton buttonRef={x} label={t('shellCards.update.hide')} onClick={() => setAsking(true)} />}
      </div>
      <p className={danger ? 'is-bad' : undefined} aria-live={kind === 'running' ? 'polite' : undefined}>
        {kind === 'running' && step ? <span className="sr-only">{t('shellCards.update.stepOf', { number: step.number, total: step.total })}</span> : null}{detail}
      </p>
      {kind === 'available' && model.breaking && <p className="is-warn">{t('shellCards.update.breaking')}</p>}
      {kind === 'available' && current && <div className="shell-ticket-have"><span>{t('shellCards.update.youHave')}</span><b>{current}</b></div>}
    </div>
    <div className="shell-ticket-stub">
      {kind === 'running'
        ? <>
          <span className="shell-ticket-segments" aria-hidden="true">{Array.from({ length: step?.total ?? 5 }, (_, index) => <i key={index} className={step && index < step.number - 1 ? 'on' : index === (step?.number ?? 1) - 1 ? 'live' : ''} />)}</span>
          <span className="shell-ticket-n">{step ? t('shellCards.update.stepProgress', { number: step.number, total: step.total }) : ''}</span>
        </>
        : kind === 'rollback' ? <Button variant="destructive" className="w-full" onClick={onOpenDialog}>{t('shellCards.update.openSteps')}</Button>
        : <>
          <Button variant={kind === 'blocked' || kind === 'failed' ? 'outline' : 'default'} onClick={onOpenDialog}>
            {kind === 'blocked' ? t('shellCards.update.seeSteps') : kind === 'failed' ? t('shellCards.update.viewDetails') : model.needsDatabase || model.breaking ? t('shellCards.update.reviewUpdate') : t('shellCards.update.update')}
          </Button>
          {kind !== 'failed' && <button type="button" className="shell-card-link" onClick={onOpenDialog}>{t('shellCards.update.whatsNew')}</button>}
        </>}
    </div>
  </aside>
}

export function UpdateRow({ model, onOpen }: { model: Model; onOpen: () => void }) {
  const { t } = useTranslation()
  const alert = model.kind === 'failed' || model.kind === 'rollback'
  const step = stepOf(model.progress)
  return <button type="button" className={`shell-card-row is-update${alert ? ' is-alert' : ''}`} aria-expanded="false" onClick={onOpen}>
    {model.kind === 'running' ? <LoaderCircle className="is-spinning" aria-hidden="true" strokeWidth={1.75} /> : alert ? <TriangleAlert aria-hidden="true" strokeWidth={1.75} /> : <ArrowUpCircle aria-hidden="true" strokeWidth={1.75} />}
    <span className="shell-card-row-title">{updateRowLabel(model)}</span>
    {model.kind === 'running' && step && <span className="shell-card-row-end">{t('shellCards.update.stepProgress', { number: step.number, total: step.total })}</span>}
    <ChevronUp aria-hidden="true" strokeWidth={1.75} />
  </button>
}
