import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Circle, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { ApiError } from '@/libs/api/client'
import { getPlatformUpdate } from '@/libs/platform/api'
import { platformQueryKeys } from '@/libs/platform/hooks'
import { isCompanyServer } from '@/libs/setup/install'
import { getUpdateProgress, type UpdateJob, type UpdateProgress } from '@/libs/updates/api'
import { leaveUpdateScreen, useUpdateStore } from '@/stores/update-store'
import { useUpdatingStore } from '@/stores/updating-store'
import { useAuth } from '@/stores/auth-store'
import { applyInertUnderlay, hasUnsavedTypedText, isEditableField } from './update-draft'
import { UpdatedNoticeBar, UpdatingOverlay } from './updating-overlay'
import './updates.css'

const POLL_MS = 1500
const SILENCE_LIMIT_MS = 5 * 60_000

function formatPauseDuration(pausedAt: string | null | undefined, finishedAt: string | null | undefined): string | null {
  if (!pausedAt || !finishedAt) return null
  const start = Date.parse(pausedAt)
  const end = Date.parse(finishedAt)
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null
  const minutes = Math.max(1, Math.round((end - start) / 60_000))
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

/**
 * Shows the owner's full-screen update view when an update is paused or restarting (keeping the
 * underlay mounted and inert for server installs so edits made during download survive), monitors
 * any waiting/downloading server update globally, and keeps the app mounted underneath
 * UpdatingOverlay during a company-server pause so everyone's unsaved typed text survives.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const job = useUpdateStore((state) => state.job)
  const watching = useUpdateStore((state) => state.watching)
  const begin = useUpdateStore((state) => state.begin)
  const stopWatching = useUpdateStore((state) => state.stopWatching)
  const clearJob = useUpdateStore((state) => state.clear)
  const finishWithNotice = useUpdatingStore((state) => state.finishWithNotice)
  const updatingActive = useUpdatingStore((state) => state.active)
  const { user } = useAuth()
  const underlayRef = useRef<HTMLDivElement>(null)
  const dirtyElementsRef = useRef<WeakSet<Element>>(new WeakSet())

  // Track edits continuously with a WeakSet so detached dialogs are never retained in memory and
  // controlled fields / contenteditable editors edited before a pause are always preserved.
  useEffect(() => {
    const onInput = (event: Event) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.closest('.updating-backdrop') || target.closest('.update-screen')) return
      const editable = target.closest('[contenteditable="true"]')
      if (editable) {
        dirtyElementsRef.current.add(editable)
      } else if (isEditableField(target)) {
        dirtyElementsRef.current.add(target)
      }
    }
    document.body.addEventListener('input', onInput, true)
    return () => document.body.removeEventListener('input', onInput, true)
  }, [])

  // Monitor a waiting/downloading server update outside Administration so closing Settings or
  // starting from the sidebar card still transitions to the full-screen gate once paused/restarting.
  useEffect(() => {
    if (job || !watching) return
    let stopped = false
    let timer = 0
    const token = watching.token
    async function poll() {
      try {
        const next = await getUpdateProgress(token)
        if (stopped) return
        if (next.paused === true || next.state === 'restarting') {
          begin(next.installKind ? { ...watching!, installKind: next.installKind } : watching!)
          return
        }
        if (next.state === 'succeeded' || next.state === 'failed' || next.state === 'rollback-failed') {
          stopWatching()
          void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
          return
        }
      } catch (error) {
        if (stopped) return
        // If another tab cancelled the waiting request, progress returns 404. Reconcile with the
        // platform summary and clear the stale watch when this token is gone.
        if (error instanceof ApiError && error.status === 404) {
          try {
            const summary = await getPlatformUpdate()
            if (stopped) return
            queryClient.setQueryData(platformQueryKeys.update(), summary)
            if (!summary.job || summary.job.token !== token) {
              stopWatching()
              return
            }
          } catch {
            // Transient outage while reconciling: keep retrying below.
          }
        }
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [job, watching, begin, stopWatching, queryClient])

  const isServerJob = job ? (job.installKind === 'server' || (job.installKind === undefined && isCompanyServer)) : false

  // Non-server (trial) installs keep their original full replacement behaviour.
  if (job && !isServerJob) {
    return (
      <UpdateScreen
        job={job}
        overlay={false}
        underlayRef={underlayRef}
        onOpenZentra={() => leaveUpdateScreen()}
      />
    )
  }

  const showUpdatingPage = !job && updatingActive && !user
  const showUpdatingOverlay = !job && updatingActive && Boolean(user)

  return (
    <>
      <div ref={underlayRef} className="update-underlay" hidden={showUpdatingPage || undefined}>
        <UpdatedNoticeBar />
        {children}
      </div>
      {job && isServerJob && (
        <UpdateScreen
          job={job}
          overlay
          underlayRef={underlayRef}
          onOpenZentra={(screenEl, succeeded, nextUrl) => {
            if (hasUnsavedTypedText(screenEl, dirtyElementsRef.current)) {
              clearJob()
              void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
              finishWithNotice(
                succeeded
                  ? (nextUrl
                    ? 'Zentra was updated. Save your text, then reload to view What’s new.'
                    : 'Zentra was updated. Save your text, then reload.')
                  : 'Zentra is back. Save your text, then reload.',
                nextUrl ?? null,
              )
            } else {
              leaveUpdateScreen(nextUrl)
            }
          }}
        />
      )}
      {showUpdatingPage && <UpdatingOverlay variant="page" underlayRef={underlayRef} dirtyElementsRef={dirtyElementsRef} />}
      {showUpdatingOverlay && <UpdatingOverlay variant="overlay" underlayRef={underlayRef} dirtyElementsRef={dirtyElementsRef} />}
    </>
  )
}

function UpdateScreen({
  job,
  overlay,
  underlayRef,
  onOpenZentra,
}: {
  job: UpdateJob
  overlay: boolean
  underlayRef: RefObject<HTMLDivElement | null>
  onOpenZentra: (screenEl: HTMLElement | null, succeeded: boolean, nextUrl?: string) => void
}) {
  const queryClient = useQueryClient()
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [reachable, setReachable] = useState(true)
  const [silent, setSilent] = useState(false)
  const [missing, setMissing] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const screenRef = useRef<HTMLElement>(null)
  const logRef = useRef<HTMLPreElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const finished = missing || progress?.state === 'succeeded' || progress?.state === 'failed' || progress?.state === 'rollback-failed'
  const isServerJob = (progress?.installKind ?? job.installKind) === 'server'
    || (progress?.installKind === undefined && job.installKind === undefined && isCompanyServer)

  useEffect(() => {
    if (!overlay) return
    const restore = applyInertUnderlay(screenRef.current, underlayRef.current)
    headingRef.current?.focus()
    return restore
  }, [overlay, underlayRef])

  useEffect(() => {
    if (finished) return
    let stopped = false
    let timer = 0
    let heard = Date.now()
    async function poll() {
      try {
        const next = await getUpdateProgress(job.token)
        if (stopped) return
        heard = Date.now()
        setProgress(next)
        setReachable(true)
        setSilent(false)
        if (next.state === 'succeeded' || next.state === 'failed' || next.state === 'rollback-failed') {
          return
        }
      } catch (error) {
        if (stopped) return
        // Reconcile a 404 against the platform summary so a superseded/cancelled persisted job
        // lets the owner exit cleanly instead of leaving only Try again forever.
        if (isServerJob && error instanceof ApiError && error.status === 404) {
          try {
            const summary = await getPlatformUpdate()
            if (stopped) return
            queryClient.setQueryData(platformQueryKeys.update(), summary)
            if (!summary.job || summary.job.token !== job.token) {
              setMissing(true)
              setSilent(false)
              return
            }
          } catch {
            // Transient outage while reconciling: fall through and keep retrying.
          }
        }
        setReachable(false)
        setSilent(Date.now() - heard > SILENCE_LIMIT_MS)
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [job.token, finished, retryTick, isServerJob, queryClient])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [progress?.log.length])

  const phaseKey = missing ? 'missing' : silent && !finished ? 'silent' : (progress?.state ?? 'running')
  useEffect(() => {
    headingRef.current?.focus()
  }, [phaseKey])

  const retryNow = useCallback(() => {
    setSilent(false)
    setRetryTick((tick) => tick + 1)
  }, [])

  const serverSilent = isServerJob && silent && !finished
  // Only require repair when rollback itself failed, or when a failed job is still actively paused.
  // When backup failed and the previous app already resumed (paused=false, rolledBack=false), offer
  // Open Zentra with the failure reason instead of trapping the owner on the repair screen.
  const serverNeedsRepair = isServerJob && (
    progress?.state === 'rollback-failed'
    || (progress?.state === 'failed' && progress.paused === true && !progress.rolledBack)
  )
  const serverRolledBack = isServerJob && progress?.state === 'failed' && progress.rolledBack === true
  const serverResumedWithoutRollback = isServerJob && progress?.state === 'failed' && !progress.rolledBack && progress.paused !== true
  const pauseDuration = formatPauseDuration(progress?.pausedAt, progress?.finishedAt)

  const title = missing
    ? 'This update has ended.'
    : serverSilent
    ? 'Zentra hasn’t answered for a while'
    : isServerJob
      ? progress?.state === 'succeeded'
        ? `Zentra is now v${job.to}`
        : serverRolledBack
          ? `Zentra is back on v${job.from}.`
          : serverResumedWithoutRollback
            ? 'The update didn’t finish.'
            : serverNeedsRepair
              ? 'Zentra needs help on the server.'
              : `Updating to v${job.to}`
      : progress?.state === 'succeeded'
        ? `Updated to v${job.to}`
        : progress?.state === 'failed'
          ? `Update failed. You are still on v${job.from}`
          : progress?.state === 'rollback-failed'
            ? 'Update failed and needs your help'
            : `Updating v${job.from} → v${job.to}`

  const note = missing
    ? 'Another update may have replaced it, or it was cancelled.'
    : serverSilent
    ? 'The update may still be running. On the server, run:'
    : isServerJob
      ? progress?.state === 'succeeded'
        ? (pauseDuration ? `It was paused for ${pauseDuration}.` : 'The new version is running.')
        : serverRolledBack
          ? `The update to v${job.to} failed. No data was lost.${progress.message ? ` ${progress.message}` : ''}`
          : serverResumedWithoutRollback
            ? `You are still on v${job.from}. Zentra is running.${progress.message ? ` ${progress.message}` : ''}`
            : serverNeedsRepair
              ? 'Your backup is safe. On the server, run:'
              : !reachable
                ? 'Restarting Zentra. This page reconnects by itself.'
                : 'Zentra is paused. You can close this page; the update goes on.'
      : progress?.state === 'succeeded'
        ? 'The new version is running.'
        : finished
          ? progress?.message
          : silent
            ? 'No answer from the app for a while. Look at the terminal running "pnpm start".'
            : !reachable
              ? 'Restarting the app. This page reconnects by itself.'
              : 'Keep this tab open, and the terminal running "pnpm start".'

  const showLogOpen = !isServerJob && (!finished || progress?.state !== 'succeeded')

  const content = (
    <main ref={screenRef} className={`update-screen${overlay ? ' is-overlay' : ''}`}>
      <section className="update-panel" aria-labelledby="update-title">
        <h1 id="update-title" ref={headingRef} tabIndex={-1}>{title}</h1>
        <p className="update-status" role="status">{note}</p>
        {serverSilent && <CopyTextField label="command" value="sudo zentra status" />}
        {serverNeedsRepair && <CopyTextField label="command" value="sudo zentra update repair" />}
        {progress && progress.steps.length > 0 && !serverSilent && (
          <ol className="update-steps">
            {progress.steps.map((step) => (
              <li key={step.id} data-state={step.state}>
                {step.state === 'done'
                  ? <Check aria-hidden="true" />
                  : step.state === 'failed'
                    ? <X aria-hidden="true" />
                    : step.state === 'running'
                      ? <LoaderCircle aria-hidden="true" className="update-spin" />
                      : <Circle aria-hidden="true" />}
                <span>
                  {step.label}
                  {step.detail ? `: ${step.detail}` : ''}
                </span>
                <span className="sr-only">: {step.state}</span>
              </li>
            ))}
          </ol>
        )}
        {Boolean(progress?.log.length) && (
          <details open={showLogOpen}>
            <summary>Log</summary>
            <pre ref={logRef} className="update-log" tabIndex={0}>{progress?.log.join('\n')}</pre>
          </details>
        )}
        {(finished || silent) && (
          <div className="update-actions">
            {missing && (
              <Button size="page" className="primary-action" onClick={() => onOpenZentra(screenRef.current, false)}>Open Zentra</Button>
            )}
            {!missing && serverSilent && (
              <Button size="page" className="primary-action" onClick={retryNow}>Try again</Button>
            )}
            {!missing && isServerJob && progress?.state === 'succeeded' && (
              <>
                <Button size="page" variant="outline" onClick={() => onOpenZentra(screenRef.current, true, '/?settings=whats-new')}>What’s new</Button>
                <Button size="page" className="primary-action" onClick={() => onOpenZentra(screenRef.current, true)}>Open Zentra</Button>
              </>
            )}
            {!missing && (serverRolledBack || serverResumedWithoutRollback) && (
              <Button size="page" className="primary-action" onClick={() => onOpenZentra(screenRef.current, false)}>Open Zentra</Button>
            )}
            {!isServerJob && (finished || silent) && (
              <Button size="page" className="primary-action" onClick={() => leaveUpdateScreen()}>
                {progress?.state === 'succeeded' ? 'Continue' : 'Back to the app'}
              </Button>
            )}
          </div>
        )}
      </section>
    </main>
  )

  return overlay ? createPortal(content, document.body) : content
}
