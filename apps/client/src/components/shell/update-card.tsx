import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronUp, CircleAlert, Clock, EyeOff, LoaderCircle, TriangleAlert, ArrowUpCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyTextField } from '@/components/ui/copy-text-field'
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
  const current = progress.steps[index]
  return total ? { number: Math.min(index + 1, total), total, label: current?.label ?? '', detail: current?.detail ?? '' } : null
}

type Props = { model: Model; onOpenDialog: () => void; onRemind: () => void; onSkip: () => void; bare?: boolean }

export function UpdateCard({ model, onOpenDialog, onRemind, onSkip, bare }: Props) {
  const { t } = useTranslation()
  const [asking, setAsking] = useState(false)
  const x = useRef<HTMLButtonElement>(null)
  const wasAsking = useRef(false)
  useEffect(() => { if (wasAsking.current && !asking) x.current?.focus(); wasAsking.current = asking }, [asking])
  const { kind, version, current, isServerInstall } = model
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
  const waiting = kind === 'running' && isServerInstall && model.jobState === 'waiting'
  const preparing = kind === 'running' && isServerInstall && !waiting && !restarting && model.progress?.paused !== true && model.jobState === 'running'
  const stoppedBeforePause = kind === 'failed' && isServerInstall && model.progress?.rolledBack === false

  const heading = waiting
    ? (model.waitingSilent ? t('shellCards.update.notStarted') : t('shellCards.update.startingUpdate'))
    : restarting ? t('shellCards.update.restarting')
    : preparing ? t('shellCards.update.gettingReady', { version })
    : kind === 'running' ? t('shellCards.update.updatingTo', { version })
    : stoppedBeforePause ? t('shellCards.update.updateDidntStart')
    : kind === 'failed' ? t('shellCards.update.didntFinish')
    : kind === 'rollback' ? t('shellCards.update.needsHelp')
    : kind === 'blocked' ? (isServerInstall ? t('shellCards.update.updateOnServer') : t('shellCards.update.manual', { version }))
    : <><Version version={version} current={current} />{t('shellCards.update.isOutSuffix')}</>

  const detail = waiting
    ? (model.waitingSilent ? t('shellCards.update.notStartedBody') : t('shellCards.update.starting'))
    : restarting ? t('shellCards.update.backSoon')
    : preparing
      ? (step?.label ? `${step.label}${step.detail ? `: ${step.detail}` : ''}` : t('shellCards.update.starting'))
    : kind === 'running' ? (step?.label ? `${step.label}…` : t('shellCards.update.starting'))
    : stoppedBeforePause ? t('shellCards.update.stillHaveRunning', { current })
    : kind === 'failed' ? t('shellCards.update.stillOn', { current })
    : kind === 'rollback' ? t('shellCards.update.rollbackBody')
    : kind === 'blocked' ? (model.info?.blockedReason ?? (isServerInstall ? t('shellCards.update.updateOnServerBody') : t('shellCards.update.fallbackReason')))
    : model.needsDatabase ? (isServerInstall ? t('shellCards.update.dbNeededServer') : t('shellCards.update.dbNeeded'))
    : t('shellCards.update.ready')

  const glyph = kind === 'running' && !model.waitingSilent ? <LoaderCircle className="is-spinning" aria-hidden="true" strokeWidth={1.75} />
    : kind === 'failed' || kind === 'rollback' || model.waitingSilent ? <CircleAlert aria-hidden="true" strokeWidth={1.75} />
    : null

  return <aside className={`shell-card shell-ticket${danger ? ' is-danger' : ''}${bare ? ' is-bare' : ''}`} aria-label={t('shellCards.update.newVersionAria')}>
    <div className="shell-ticket-main">
      <div className="shell-ticket-head">
        {glyph && <span className={`shell-ticket-glyph${kind === 'running' && !model.waitingSilent ? '' : ' is-alert'}`}>{glyph}</span>}
        <h4>{heading}</h4>
        {hideable && <HideButton buttonRef={x} label={t('shellCards.update.hide')} onClick={() => setAsking(true)} />}
      </div>
      <p className={danger ? 'is-bad' : undefined} aria-live={kind === 'running' ? 'polite' : undefined}>
        {kind === 'running' && step ? <span className="sr-only">{t('shellCards.update.stepOf', { number: step.number, total: step.total })}</span> : null}{detail}
      </p>
      {preparing && <p>{t('shellCards.update.canKeepWorking')}</p>}
      {waiting && model.waitingSilent && <div className="mt-2"><CopyTextField label="command" value="sudo zentra status" /></div>}
      {waiting && model.waitingSilent && model.cancelError && <p className="is-bad" role="alert">{model.cancelError}</p>}
      {kind === 'blocked' && isServerInstall && <div className="mt-2"><CopyTextField label="command" value={model.info?.manualSteps[0] || 'sudo zentra update'} /></div>}
      {kind === 'available' && model.breaking && <p className="is-warn">{t('shellCards.update.breaking')}</p>}
      {kind === 'available' && current && <div className="shell-ticket-have"><span>{t('shellCards.update.youHave')}</span><b>{current}</b></div>}
    </div>
    <div className="shell-ticket-stub">
      {waiting && model.waitingSilent ? (
        <>
          <Button variant="outline" disabled={model.cancelling} onClick={model.keepWaiting}>{t('shellCards.update.keepWaiting')}</Button>
          <button type="button" className="shell-card-link" disabled={model.cancelling} onClick={() => void model.cancel()}>
            {model.cancelling ? t('shellCards.update.cancelling') : t('shellCards.update.cancelUpdate')}
          </button>
        </>
      ) : kind === 'running'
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
