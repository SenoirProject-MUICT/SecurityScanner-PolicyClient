import { CopyTextField } from '@/components/ui/copy-text-field'
import { isCompanyServer } from '@/libs/setup/install'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Circle, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getUpdateProgress, type UpdateJob, type UpdateProgress } from '@/libs/updates/api'
import { leaveUpdateScreen, useUpdateStore } from '@/stores/update-store'
import './updates.css'

const POLL_MS = 1500
const SILENCE_LIMIT_MS = 5 * 60_000

/**
 * Replaces the whole app while an update runs. The router is not mounted, so nothing calls the
 * stopped API (which would sign the user out).
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const job = useUpdateStore((state) => state.job)
  return job ? <UpdateScreen job={job} /> : children
}

function UpdateScreen({ job }: { job: UpdateJob }) {
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [reachable, setReachable] = useState(true)
  const [silent, setSilent] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)
  const finished = progress?.state === 'succeeded' || progress?.state === 'failed' || progress?.state === 'rollback-failed'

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
      } catch {
        // Expected while the app restarts.
        if (stopped) return
        setReachable(false)
        setSilent(Date.now() - heard > SILENCE_LIMIT_MS)
      }
      timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [job.token, finished])

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }) }, [progress?.log.length])

  const serverSilent = isCompanyServer && silent && !finished
  const title = serverSilent ? 'Zentra hasn’t answered for a while'
    : progress?.state === 'succeeded' ? `Updated to v${job.to}`
    : progress?.state === 'failed' ? `Update failed. You are still on v${job.from}`
    : progress?.state === 'rollback-failed' ? 'Update failed and needs your help'
    : `Updating v${job.from} → v${job.to}`
  const note = progress?.state === 'succeeded' ? 'The new version is running.'
    : finished ? progress?.message
    : serverSilent ? 'The update may still be running. On the server, run:'
    : isCompanyServer ? 'Zentra is paused. You can close this page; the update goes on.'
    : silent ? 'No answer from the app for a while. Look at the terminal running "pnpm start".'
    : !reachable ? 'Restarting the app. This page reconnects by itself.'
    : 'Keep this tab open, and the terminal running "pnpm start".'

  return <main className="update-screen">
    <section className="update-panel" aria-labelledby="update-title">
      <h1 id="update-title">{title}</h1>
      <p className="update-status" role="status">{note}</p>
      {serverSilent && <CopyTextField label="command" value="sudo zentra status" />}
      {progress && <ol className="update-steps">
        {progress.steps.map((step) => <li key={step.id} data-state={step.state}>
          {step.state === 'done' ? <Check aria-hidden="true" /> : step.state === 'failed' ? <X aria-hidden="true" /> : step.state === 'running' ? <LoaderCircle aria-hidden="true" className="update-spin" /> : <Circle aria-hidden="true" />}
          <span>{step.label}</span><span className="sr-only">: {step.state}</span>
        </li>)}
      </ol>}
      {Boolean(progress?.log.length) && <details open={!finished || progress?.state !== 'succeeded'}>
        <summary>Log</summary>
        <pre ref={logRef} className="update-log" tabIndex={0}>{progress?.log.join('\n')}</pre>
      </details>}
      {(finished || silent) && <div className="update-actions"><Button size="page" className="primary-action" onClick={leaveUpdateScreen}>{progress?.state === 'succeeded' ? 'Continue' : 'Back to the app'}</Button></div>}
    </section>
  </main>
}
