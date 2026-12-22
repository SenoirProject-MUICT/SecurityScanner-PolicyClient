import { useEffect, useRef, useState } from 'react'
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
  const [asking, setAsking] = useState(false)
  const x = useRef<HTMLButtonElement>(null)
  const wasAsking = useRef(false)
  useEffect(() => { if (wasAsking.current && !asking) x.current?.focus(); wasAsking.current = asking }, [asking])
  const { kind, version, current } = model
  const hideable = kind === 'available' || kind === 'blocked'
  // An update that starts or fails elsewhere makes the card unhideable: drop the question so the job status shows.
  if (asking && !hideable) setAsking(false)

  if (asking && hideable) return <ChoiceView label="Hide this update" title="Hide this update?" hint="You can still update from Administration." onKeep={() => setAsking(false)}>
    <ChoiceOption first icon={<Clock aria-hidden="true" strokeWidth={1.75} />} label="Remind me tomorrow" onClick={() => { setAsking(false); onRemind() }} />
    <ChoiceOption icon={<EyeOff aria-hidden="true" strokeWidth={1.75} />} label={`Skip ${version}`} hint="until a newer one" onClick={() => { setAsking(false); onSkip() }} />
  </ChoiceView>

  const danger = kind === 'rollback'
  const step = stepOf(model.progress)
  const restarting = kind === 'running' && model.jobState === 'restarting'
  const heading = kind === 'running' ? (restarting ? 'Restarting Policy Desk' : `Updating to ${version}`)
    : kind === 'failed' ? 'Update didn’t finish'
    : kind === 'rollback' ? 'The update needs your help'
    : kind === 'blocked' ? `${version} needs a manual update`
    : <><Version version={version} current={current} /> is out</>
  const detail = kind === 'running' ? (restarting ? 'Back in about a minute. This page reconnects by itself.' : step?.label ? `${step.label}…` : 'Starting…')
    : kind === 'failed' ? `You’re still on ${current}. Nothing changed.`
    : kind === 'rollback' ? 'It stopped and couldn’t undo itself. Follow the manual steps.'
    : kind === 'blocked' ? (model.info?.blockedReason ?? 'This server can’t update itself.')
    : model.needsDatabase ? 'Includes a database update. Policy Desk is offline for about 2 minutes.'
    : 'A new version of Policy Desk is ready to install.'
  const glyph = kind === 'running' ? <LoaderCircle className="is-spinning" aria-hidden="true" strokeWidth={1.75} />
    : kind === 'failed' || kind === 'rollback' ? <CircleAlert aria-hidden="true" strokeWidth={1.75} />
    : null

  return <aside className={`shell-card shell-ticket${danger ? ' is-danger' : ''}${bare ? ' is-bare' : ''}`} aria-label="New version available">
    <div className="shell-ticket-main">
      <div className="shell-ticket-head">
        {glyph && <span className={`shell-ticket-glyph${kind === 'running' ? '' : ' is-alert'}`}>{glyph}</span>}
        <h4>{heading}</h4>
        {hideable && <HideButton buttonRef={x} label="Hide this update" onClick={() => setAsking(true)} />}
      </div>
      <p className={danger ? 'is-bad' : undefined} aria-live={kind === 'running' ? 'polite' : undefined}>
        {kind === 'running' && step ? <span className="sr-only">{`Step ${step.number} of ${step.total}, `}</span> : null}{detail}
      </p>
      {kind === 'available' && model.breaking && <p className="is-warn">Has breaking changes. Read them before you update.</p>}
      {kind === 'available' && current && <div className="shell-ticket-have"><span>You have</span><b>{current}</b></div>}
    </div>
    <div className="shell-ticket-stub">
      {kind === 'running'
        ? <>
          <span className="shell-ticket-segments" aria-hidden="true">{Array.from({ length: step?.total ?? 5 }, (_, index) => <i key={index} className={step && index < step.number - 1 ? 'on' : index === (step?.number ?? 1) - 1 ? 'live' : ''} />)}</span>
          <span className="shell-ticket-n">{step ? `${step.number} of ${step.total}` : ''}</span>
        </>
        : kind === 'rollback' ? <Button variant="destructive" className="w-full" onClick={onOpenDialog}>Open the steps</Button>
        : <>
          <Button variant={kind === 'blocked' || kind === 'failed' ? 'outline' : 'default'} onClick={onOpenDialog}>
            {kind === 'blocked' ? 'See the steps' : kind === 'failed' ? 'View details' : model.needsDatabase || model.breaking ? 'Review update' : 'Update'}
          </Button>
          {kind !== 'failed' && <button type="button" className="shell-card-link" onClick={onOpenDialog}>What’s new</button>}
        </>}
    </div>
  </aside>
}

export function UpdateRow({ model, onOpen }: { model: Model; onOpen: () => void }) {
  const alert = model.kind === 'failed' || model.kind === 'rollback'
  const step = stepOf(model.progress)
  return <button type="button" className={`shell-card-row is-update${alert ? ' is-alert' : ''}`} aria-expanded="false" onClick={onOpen}>
    {model.kind === 'running' ? <LoaderCircle className="is-spinning" aria-hidden="true" strokeWidth={1.75} /> : alert ? <TriangleAlert aria-hidden="true" strokeWidth={1.75} /> : <ArrowUpCircle aria-hidden="true" strokeWidth={1.75} />}
    <span className="shell-card-row-title">{updateRowLabel(model)}</span>
    {model.kind === 'running' && step && <span className="shell-card-row-end">{step.number} of {step.total}</span>}
    <ChevronUp aria-hidden="true" strokeWidth={1.75} />
  </button>
}
