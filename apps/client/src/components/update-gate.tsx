import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Circle, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { isCompanyServer } from '@/libs/setup/install'
import { getUpdateProgress, type UpdateJob, type UpdateProgress } from '@/libs/updates/api'
import { leaveUpdateScreen, useUpdateStore } from '@/stores/update-store'
import { useUpdatingStore } from '@/stores/updating-store'
import { useAuth } from '@/stores/auth-store'
import { UpdatedNoticeBar, UpdatingOverlay } from './updating-overlay'
import './updates.css'

const POLL_MS = 1500
const SILENCE_LIMIT_MS = 5 * 60_000

function formatPauseDuration(startedAt: string | null | undefined, endedAt: number | null): string {
  if (!startedAt || endedAt === null) return 'a few minutes'
  const start = Date.parse(startedAt)
  if (Number.isNaN(start) || endedAt <= start) return 'a minute'
  const minutes = Math.max(1, Math.round((endedAt - start) / 60_000))
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

/**
 * Shows the owner's full-screen update view when they own an active update job, and otherwise
 * keeps the app mounted underneath UpdatingOverlay during a company-server pause so typed text
 * is never lost.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const job = useUpdateStore((state) => state.job)
  const updatingActive = useUpdatingStore((state) => state.active)
  const { user } = useAuth()
  const underlayRef = useRef<HTMLDivElement>(null)

  if (job) return <UpdateScreen job={job} />

  const showUpdatingPage = updatingActive && !user
  const showUpdatingOverlay = updatingActive && Boolean(user)

  return (
    <>
      <div ref={underlayRef} className="update-underlay" hidden={showUpdatingPage || undefined}>
        <UpdatedNoticeBar />
        {children}
      </div>
      {showUpdatingPage && <UpdatingOverlay variant="page" underlayRef={underlayRef} />}
      {showUpdatingOverlay && <UpdatingOverlay variant="overlay" underlayRef={underlayRef} />}
    </>
  )
}

function UpdateScreen({ job }: { job: UpdateJob }) {
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [reachable, setReachable] = useState(true)
  const [silent, setSilent] = useState(false)
  const [finishedAt, setFinishedAt] = useState<number | null>(null)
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
          setFinishedAt(Date.now())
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
  const title = serverSilent
    ? 'Zentra hasn’t answered for a while'
    : isServerJob
      ? progress?.state === 'succeeded'
        ? `Zentra is now v${job.to}`
        : progress?.state === 'failed'
          ? `Zentra is back on v${job.from}.`
          : progress?.state === 'rollback-failed'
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
        ? `It was paused for ${formatPauseDuration(progress.startedAt, finishedAt)}.`
        : progress?.state === 'failed'
          ? `The update to v${job.to} failed. No data was lost.${progress.message ? ` ${progress.message}` : ''}`
          : progress?.state === 'rollback-failed'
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
        {isServerJob && progress?.state === 'rollback-failed' && <CopyTextField label="command" value="sudo zentra repair" />}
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
            {isServerJob && progress?.state === 'failed' && (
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
