import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ReleaseList } from '@/components/release-list'
import { BRAND } from '@/constants/brand'
import { platformQueryKeys } from '@/libs/platform/hooks'
import { safeHttpsUrl } from '@/libs/platform/urls'
import { startUpdate, UpdateRefused, type UpdateInfo, type UpdateJob } from '@/libs/updates/api'
import { useUpdateStore } from '@/stores/update-store'
import './updates.css'

type Props = {
  info: UpdateInfo & { installKind?: 'trial' | 'server' }
  workspaceId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Override how the update is started (e.g. POST /platform/update). */
  start?: (version: string) => Promise<UpdateJob>
  /** Called with the started job instead of immediately opening UpdateGate. */
  onStarted?: (job: UpdateJob) => void
  /** Optional count when only summary release metadata is available. */
  releasesBehind?: number
  /** Lift z-index above the Settings overlay when opened from Administration. */
  aboveSettings?: boolean
}

/** First what changes, then a confirmation with the Update button. */
export function UpdateDialog({ info, workspaceId = '', open, onOpenChange, start, onStarted, releasesBehind, aboveSettings = false }: Props) {
  const queryClient = useQueryClient()
  const begin = useUpdateStore((state) => state.begin)
  const watch = useUpdateStore((state) => state.watch)
  const [confirming, setConfirming] = useState(false)
  const [starting, setStarting] = useState(false)
  const [problem, setProblem] = useState<{ message: string; manualSteps: string[] } | null>(null)
  const release = info.latest
  if (!release) return null

  const server = info.installKind === 'server'

  async function update(version: string) {
    setStarting(true)
    setProblem(null)
    try {
      const started = await (start ? start(version) : startUpdate(workspaceId, version))
      const job: UpdateJob = server ? { ...started, installKind: 'server' } : started
      if (onStarted) {
        if (server) watch(job)
        setStarting(false)
        setConfirming(false)
        onOpenChange(false)
        onStarted(job)
      } else if (server) {
        watch(job)
        void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
        setStarting(false)
        setConfirming(false)
        onOpenChange(false)
      } else {
        begin(job)
      }
    } catch (cause) {
      setProblem({ message: cause instanceof Error ? cause.message : 'The update could not start.', manualSteps: cause instanceof UpdateRefused ? cause.manualSteps : [] })
      setStarting(false)
    }
  }

  function change(next: boolean) {
    if (starting) return
    if (!next) { setConfirming(false); setProblem(null) }
    onOpenChange(next)
  }

  const manualSteps = problem?.manualSteps.length ? problem.manualSteps : info.manualSteps
  const count = info.releases.length || releasesBehind || 1
  const breaking = info.releases.some((item) => item.breaking)
  const migrations = info.releases.some((item) => item.hasMigrations)

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        overlayClassName={aboveSettings ? 'z-(--z-alert)' : undefined}
        className={`update-dialog sm:max-w-xl${aboveSettings ? ' z-(--z-alert)' : ''}`}
        showCloseButton={!starting}
      >
        <DialogHeader>
          <DialogTitle>
            {confirming && server ? `Update to v${release.version}?` : `Update to v${release.version}`}
          </DialogTitle>
          <DialogDescription>
            You have v{info.currentVersion}. {count === 1 ? 'This release is' : `These ${count} releases are`} new to you.
          </DialogDescription>
        </DialogHeader>
        {confirming
          ? <ul className="update-facts">
            {server ? (
              <>
                <li>{BRAND.name} keeps working while it downloads. Then it pauses for a few minutes, for everyone.</li>
                <li>Your data is backed up first. If anything fails, {BRAND.name} goes back to v{info.currentVersion} by itself.</li>
              </>
            ) : (
              <>
                <li>{BRAND.name} stops for a few minutes, so everyone using it should save first.</li>
                {migrations && <li>The database changes. It is backed up first, and restored if the update fails.</li>}
              </>
            )}
            {breaking && <li><strong>Includes breaking changes.</strong> Check the notes for anything you need to do.</li>}
          </ul>
          : info.releases.length > 0
            ? <section aria-label="Changes" className="update-changes" tabIndex={0}><ReleaseList releases={info.releases} /></section>
            : <section aria-label="Changes" className="update-changes" tabIndex={0}>
              <p className="text-sm text-muted-foreground">
                Release v{release.version} is ready to install.
                {safeHttpsUrl(release.url) && <> <a className="underline underline-offset-3" href={safeHttpsUrl(release.url) ?? undefined} target="_blank" rel="noopener noreferrer">View release notes on GitHub</a>.</>}
              </p>
            </section>}
        {(problem || info.blockedReason) && <div className="update-problem" role="alert">
          <p>{problem?.message ?? info.blockedReason}</p>
          {manualSteps.length > 0 && <>
            <p>To update by hand:</p>
            <ol>{manualSteps.map((line) => <li key={line}><code>{line}</code></li>)}</ol>
          </>}
        </div>}
        <DialogFooter>
          {problem ? (
            <Button variant="outline" onClick={() => change(false)}>Close</Button>
          ) : confirming ? (
            <Button variant="outline" disabled={starting} onClick={() => { setConfirming(false); setProblem(null) }}>Back</Button>
          ) : (
            <Button variant="outline" onClick={() => change(false)}>Not now</Button>
          )}
          {info.canUpdate && !confirming && !problem && (
            <Button className="primary-action" onClick={() => setConfirming(true)}>Continue</Button>
          )}
          {info.canUpdate && confirming && !problem && (
            <Button className="primary-action" focusableWhenDisabled disabled={starting} onClick={() => void update(release.tag)}>
              {starting ? (server ? 'Starting…' : 'Checking…') : 'Update'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
