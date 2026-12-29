import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Circle, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { platformQueryKeys } from '@/libs/platform/hooks'
import { isCompanyServer } from '@/libs/setup/install'
import { getUpdateProgress, type UpdateJob, type UpdateProgress } from '@/libs/updates/api'
import { leaveUpdateScreen, useUpdateStore } from '@/stores/update-store'
import { useUpdatingStore } from '@/stores/updating-store'
import { useAuth } from '@/stores/auth-store'
import { UpdatedNoticeBar, UpdatingOverlay } from './updating-overlay'
import './updates.css'

const POLL_MS = 1500
const SILENCE_LIMIT_MS = 5 * 60_000
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number'])

function isEditableField(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly
  if (el instanceof HTMLInputElement) return !el.readOnly && TEXT_INPUT_TYPES.has((el.type || '').toLowerCase())
  return el.closest('[contenteditable="true"]') !== null
}

function formatPauseDuration(pausedAt: string | null | undefined, finishedAt: string | null | undefined): string | null {
  if (!pausedAt || !finishedAt) return null
  const start = Date.parse(pausedAt)
  const end = Date.parse(finishedAt)
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null
  const minutes = Math.max(1, Math.round((end - start) / 60_000))
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

/**
 * Shows the owner's full-screen update view when an update is paused or restarting, monitors any
 * waiting/downloading server update globally so closing Settings still transitions cleanly, and
 * keeps the app mounted underneath UpdatingOverlay during a company-server pause so typed text
 * (including controlled React inputs and contenteditable editors edited before the 503) survives.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const job = useUpdateStore((state) => state.job)
  const watching = useUpdateStore((state) => state.watching)
  const begin = useUpdateStore((state) => state.begin)
  const stopWatching = useUpdateStore((state) => state.stopWatching)
  const updatingActive = useUpdatingStore((state) => state.active)
  const { user } = useAuth()
  const underlayRef = useRef<HTMLDivElement>(null)
  const dirtyElementsRef = useRef<Set<Element>>(new Set())

  // Track edits continuously while the app is mounted so controlled fields (whose defaultValue React
  // may sync to value) and contenteditable editors edited BEFORE a 503 pause are never lost.
  useEffect(() => {
    const onInput = (event: Event) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.closest('.updating-backdrop')) return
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
    async function poll() {
      if (!watching) return
      try {
        const next = await getUpdateProgress(watching.token)
        if (stopped) return
        if (next.paused === true || next.state === 'restarting') {
          begin(next.installKind ? { ...watching, installKind: next.installKind } : watching)
          return
        }
        if (next.state === 'succeeded' || next.state === 'failed' || next.state === 'rollback-failed') {
          stopWatching()
          void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
          return
        }
      } catch {
        // Expected while waiting for the helper to write status.json.
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [job, watching, begin, stopWatching, queryClient])

  if (job) return <UpdateScreen job={job} />

  const showUpdatingPage = updatingActive && !user
  const showUpdatingOverlay = updatingActive && Boolean(user)

  return (
    <>
      <div ref={underlayRef} className="update-underlay" hidden={showUpdatingPage || undefined}>
        <UpdatedNoticeBar />
        {children}
      </div>
      {showUpdatingPage && <UpdatingOverlay variant="page" underlayRef={underlayRef} dirtyElementsRef={dirtyElementsRef} />}
      {showUpdatingOverlay && <UpdatingOverlay variant="overlay" underlayRef={underlayRef} dirtyElementsRef={dirtyElementsRef} />}
    </>
  )
}

function UpdateScreen({ job }: { job: UpdateJob }) {
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [reachable, setReachable] = useState(true)
  const [silent, setSilent] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const logRef = useRef<HTMLPreElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const finished = progress?.state === 'succeeded' || progress?.state === 'failed' || progress?.state === 'rollback-failed'
  const isServerJob = (progress?.installKind ?? job.installKind) === 'server'
    || (progress?.installKind === undefined && job.installKind === undefined && isCompanyServer)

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
      } catch {
        // Expected while the app restarts.
        if (stopped) return
        setReachable(false)
        setSilent(Date.now() - heard > SILENCE_LIMIT_MS)
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [job.token, finished, retryTick])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [progress?.log.length])

  const phaseKey = silent && !finished ? 'silent' : (progress?.state ?? 'running')
  useEffect(() => {
    headingRef.current?.focus()
  }, [phaseKey])

  const retryNow = useCallback(() => {
    setSilent(false)
    setRetryTick((tick) => tick + 1)
  }, [])

  const serverSilent = isServerJob && silent && !finished
  // A failed server job with rolledBack=false (e.g. restarting the previous app failed while still paused)
  // must route to the repair screen rather than claiming the previous version is back.
  const serverNeedsRepair = isServerJob && (
    progress?.state === 'rollback-failed'
    || (progress?.state === 'failed' && !progress.rolledBack)
  )
  const serverRolledBack = isServerJob && progress?.state === 'failed' && progress.rolledBack === true
  const pauseDuration = formatPauseDuration(progress?.pausedAt, progress?.finishedAt)

  const title = serverSilent
    ? 'Zentra hasn’t answered for a while'
    : isServerJob
      ? progress?.state === 'succeeded'
        ? `Zentra is now v${job.to}`
        : serverRolledBack
          ? `Zentra is back on v${job.from}.`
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

  const note = serverSilent
    ? 'The update may still be running. On the server, run:'
    : isServerJob
      ? progress?.state === 'succeeded'
        ? (pauseDuration ? `It was paused for ${pauseDuration}.` : 'The new version is running.')
        : serverRolledBack
          ? `The update to v${job.to} failed. No data was lost.${progress.message ? ` ${progress.message}` : ''}`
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

  return (
    <main className="update-screen">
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
            {serverSilent && (
              <Button size="page" className="primary-action" onClick={retryNow}>Try again</Button>
            )}
            {isServerJob && progress?.state === 'succeeded' && (
              <>
                <Button size="page" variant="outline" onClick={() => leaveUpdateScreen('/?settings=whats-new')}>What’s new</Button>
                <Button size="page" className="primary-action" onClick={() => leaveUpdateScreen()}>Open Zentra</Button>
              </>
            )}
            {serverRolledBack && (
              <Button size="page" className="primary-action" onClick={() => leaveUpdateScreen()}>Open Zentra</Button>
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
}
