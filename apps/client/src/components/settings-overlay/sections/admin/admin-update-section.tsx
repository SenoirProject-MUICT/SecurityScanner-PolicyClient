import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, LoaderCircle, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { UpdateDialog } from '@/components/update-dialog'
import { useOpenSettings } from '@/components/shell/open-settings'
import { ApiError } from '@/libs/api/client'
import { getPlatformUpdate } from '@/libs/platform/api'
import { formatDateTime, formatLongDate, formatShortDate, formatTimeOnly } from '@/libs/platform/format'
import { safeHttpsUrl } from '@/libs/platform/urls'
import {
  isForbiddenError,
  platformQueryKeys,
  useCancelPlatformUpdate,
  useCheckPlatformUpdate,
  usePlatformUpdate,
  useStartPlatformUpdate,
} from '@/libs/platform/hooks'
import type { PlatformUpdateInfo } from '@/libs/platform/types'
import { getUpdateProgress, type UpdateJob, type UpdateProgress } from '@/libs/updates/api'
import { useUpdateStore } from '@/stores/update-store'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'
import '@/components/settings/settings-button.css'

const POLL_MS = 1500
const WAITING_SILENT_MS = 60_000

export default function AdminUpdateSection() {
  const section = sectionById('admin-update')
  const queryClient = useQueryClient()
  const query = usePlatformUpdate()
  const checkMutation = useCheckPlatformUpdate()
  const startMutation = useStartPlatformUpdate()
  const cancelMutation = useCancelPlatformUpdate()
  const openSettings = useOpenSettings()
  const beginUpdateGate = useUpdateStore((state) => state.begin)
  const stopWatching = useUpdateStore((state) => state.stopWatching)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [startedJob, setStartedJob] = useState<UpdateJob | null>(null)
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [showLog, setShowLog] = useState(false)
  const [checkErrorInline, setCheckErrorInline] = useState<string | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [silentWaitKey, setSilentWaitKey] = useState<string | null>(null)
  const [waitResetTick, setWaitResetTick] = useState(0)

  const data = query.data
  const recordedJob = data?.job
  const recordedVersion = data?.currentVersion
  const activeJob: UpdateJob | null = useMemo(() => startedJob ?? (
    recordedJob && recordedVersion
      ? { token: recordedJob.token, from: recordedVersion, to: recordedJob.to, installKind: data?.installKind }
      : null
  ), [startedJob, recordedJob, recordedVersion, data?.installKind])
  const isServerInstall = (data?.installKind ?? progress?.installKind ?? activeJob?.installKind) === 'server'
  const effectiveState = progress?.state ?? recordedJob?.state
  const isWaiting = Boolean(activeJob) && (effectiveState === 'waiting' || (isServerInstall && !progress && effectiveState === 'pending'))
  const waitKey = activeJob ? `${activeJob.token}:${waitResetTick}` : null
  const waitingSilent = Boolean(isWaiting && isServerInstall && waitKey && silentWaitKey === waitKey)
  const isFinished = progress?.state === 'succeeded' || progress?.state === 'failed' || progress?.state === 'rollback-failed'

  useEffect(() => {
    if (!activeJob || isFinished) return
    let stopped = false
    let timer = 0
    async function poll() {
      if (!activeJob) return
      try {
        const next = await getUpdateProgress(activeJob.token)
        if (stopped) return
        setProgress(next)
        if (next.paused === true || next.state === 'restarting') {
          beginUpdateGate(next.installKind ? { ...activeJob, installKind: next.installKind } : activeJob)
          return
        }
        if (next.state === 'succeeded' || next.state === 'failed' || next.state === 'rollback-failed') {
          return
        }
      } catch (error) {
        if (stopped) return
        // If another tab cancelled the waiting request, reconcile with the platform summary and
        // clear the local startedJob/progress state when this token is gone.
        if (isServerInstall && error instanceof ApiError && error.status === 404) {
          try {
            const summary = await getPlatformUpdate()
            if (stopped) return
            queryClient.setQueryData(platformQueryKeys.update(), summary)
            if (!summary.job || summary.job.token !== activeJob.token) {
              stopWatching()
              setStartedJob(null)
              setProgress(null)
              setSilentWaitKey(null)
              setCancelError(null)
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
  }, [activeJob, isFinished, beginUpdateGate, isServerInstall, queryClient, stopWatching])

  useEffect(() => {
    if (!isWaiting || !isServerInstall || !waitKey) return
    const timer = window.setTimeout(() => {
      setSilentWaitKey(waitKey)
    }, WAITING_SILENT_MS)
    return () => window.clearTimeout(timer)
  }, [isWaiting, isServerInstall, waitKey])

  if (query.isError && isForbiddenError(query.error)) {
    return <AdminLostAccess />
  }

  async function handleCheckNow() {
    setCheckErrorInline(null)
    try {
      await checkMutation.mutateAsync()
    } catch (error) {
      if (!isForbiddenError(error)) {
        setCheckErrorInline(error instanceof Error ? error.message : 'Couldn’t check for new releases.')
      }
    }
  }

  async function handleCancelUpdate() {
    if (!activeJob) return
    setCancelError(null)
    try {
      await cancelMutation.mutateAsync(activeJob.token)
      stopWatching()
      setStartedJob(null)
      setProgress(null)
      setSilentWaitKey(null)
      queryClient.setQueryData<PlatformUpdateInfo>(platformQueryKeys.update(), (current) =>
        current ? { ...current, job: null } : current,
      )
    } catch (error) {
      if (!isForbiddenError(error)) {
        setCancelError(error instanceof Error ? error.message : 'Couldn’t cancel the update.')
      }
    }
  }

  function handleKeepWaiting() {
    setSilentWaitKey(null)
    setCancelError(null)
    setWaitResetTick((tick) => tick + 1)
  }

  function handleRetryUpdate() {
    setStartedJob(null)
    setProgress(null)
    setShowLog(false)
    setCancelError(null)
    setDialogOpen(true)
  }

  return <>
    <SectionHeader section={section} />

    {query.isPending ? (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">Loading app update</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '32%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '58%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '46%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '26%' }} />
      </div>
    ) : query.isError || !data ? (
      <PlainState
        role="alert"
        title="Couldn’t load update status"
        body="Check your connection and try again."
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>}
      />
    ) : (
      <>
        <div className="adm-block">
          <SettingsRow rowId="installed-version" label="Installed">
            <div className="adm-inline">
              <strong className="so-tabular">v{data.currentVersion}</strong>
              {data.installedAt && <span className="adm-muted">since {formatLongDate(data.installedAt)}</span>}
            </div>
          </SettingsRow>
          <SettingsRow rowId="latest-release" label="Latest release">
            {data.latest ? (
              <div className="adm-inline">
                <strong className="so-tabular">v{data.latest.version}</strong>
                {data.latest.publishedAt && <span className="adm-muted">published {formatShortDate(data.latest.publishedAt)}</span>}
                {safeHttpsUrl(data.latest.url) && (
                  <a className="adm-link" href={safeHttpsUrl(data.latest.url) ?? undefined} target="_blank" rel="noopener noreferrer">
                    Release notes
                    <ExternalLink aria-hidden="true" strokeWidth={1.75} />
                  </a>
                )}
              </div>
            ) : (
              <span className="adm-muted">{data.enabled ? 'No release published yet' : 'Checks turned off'}</span>
            )}
          </SettingsRow>
          <SettingsRow label="Last checked">
            <div className="adm-col">
              <div className="adm-inline">
                <span className="so-tabular">{data.checkedAt ? formatDateTime(data.checkedAt) : 'Not checked yet'}</span>
                {data.enabled && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={checkMutation.isPending}
                    onClick={() => void handleCheckNow()}
                  >
                    {checkMutation.isPending ? 'Checking…' : 'Check now'}
                  </Button>
                )}
              </div>
              {checkErrorInline && <p className="adm-field-error" role="alert">{checkErrorInline}</p>}
            </div>
          </SettingsRow>
        </div>

        <div className="adm-block">
          <UpdateStatusBlock
            data={data}
            isServerInstall={isServerInstall}
            activeJob={activeJob}
            isWaiting={isWaiting}
            waitingSilent={waitingSilent}
            progress={progress}
            showLog={showLog}
            checking={checkMutation.isPending}
            cancelling={cancelMutation.isPending}
            cancelError={cancelError}
            onToggleLog={() => setShowLog((prev) => !prev)}
            onCheckAgain={() => void handleCheckNow()}
            onOpenDialog={() => setDialogOpen(true)}
            onRetryUpdate={handleRetryUpdate}
            onKeepWaiting={handleKeepWaiting}
            onCancelUpdate={() => void handleCancelUpdate()}
            onOpenWhatsNew={() => openSettings('whats-new')}
          />
        </div>

        {data.latest && (
          <UpdateDialog
            info={data}
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            releasesBehind={data.releasesBehind}
            aboveSettings
            start={(version) => startMutation.mutateAsync(version)}
            onStarted={(job) => {
              setProgress(null)
              setShowLog(false)
              setSilentWaitKey(null)
              setCancelError(null)
              setStartedJob(job)
            }}
          />
        )}
      </>
    )}

    <RecentChanges area="update" />
  </>
}

function UpdateStatusBlock({
  data,
  isServerInstall,
  activeJob,
  isWaiting,
  waitingSilent,
  progress,
  showLog,
  checking,
  cancelling,
  cancelError,
  onToggleLog,
  onCheckAgain,
  onOpenDialog,
  onRetryUpdate,
  onKeepWaiting,
  onCancelUpdate,
  onOpenWhatsNew,
}: {
  data: PlatformUpdateInfo
  isServerInstall: boolean
  activeJob: UpdateJob | null
  isWaiting: boolean
  waitingSilent: boolean
  progress: UpdateProgress | null
  showLog: boolean
  checking: boolean
  cancelling: boolean
  cancelError: string | null
  onToggleLog: () => void
  onCheckAgain: () => void
  onOpenDialog: () => void
  onRetryUpdate: () => void
  onKeepWaiting: () => void
  onCancelUpdate: () => void
  onOpenWhatsNew: () => void
}) {
  if (activeJob) {
    if (progress?.state === 'succeeded') {
      return (
        <div className="adm-act">
          <span className="adm-status is-ok"><i aria-hidden="true" />Updated to v{progress.to}{data.installedAt ? ` at ${formatTimeOnly(data.installedAt)}` : ''}.</span>
          <p className="adm-act-lead">Release notes for it are in What’s new.</p>
          <div className="adm-act-btns">
            <Button type="button" variant="outline" size="sm" onClick={onOpenWhatsNew}>Open What’s new</Button>
          </div>
        </div>
      )
    }

    if (progress?.state === 'failed') {
      const needsRepair = isServerInstall && progress.paused === true && !progress.rolledBack
      if (needsRepair) {
        return (
          <div className="adm-act">
            <span className="adm-status is-danger" role="alert">
              <i aria-hidden="true" />
              Zentra needs help on the server.
            </span>
            <p className="adm-act-lead">Your backup is safe. On the server, run:</p>
            <div className="mt-3">
              <CopyTextField label="command" value="sudo zentra update repair" />
            </div>
            {progress.log.length > 0 && (
              <div className="adm-act-btns">
                <Button type="button" variant="outline" size="sm" onClick={onToggleLog}>
                  {showLog ? 'Hide log' : 'Show log'}
                </Button>
              </div>
            )}
            {showLog && progress.log.length > 0 && <pre className="adm-log" tabIndex={0}>{progress.log.join('\n')}</pre>}
          </div>
        )
      }
      const stoppedBeforePause = isServerInstall && !progress.rolledBack
      return (
        <div className="adm-act">
          <span className="adm-status is-danger" role="alert">
            <i aria-hidden="true" />
            {stoppedBeforePause
              ? 'The update didn’t start.'
              : `The update to v${progress.to} failed. Zentra is back on v${progress.from}.`}
          </span>
          <p className="adm-act-lead">
            {stoppedBeforePause
              ? `You still have v${progress.from}. Zentra kept running.${progress.message ? ` ${progress.message}` : ''}`
              : (progress.message || 'Nothing was lost. The database was restored from the backup taken before the update.')}
          </p>
          <div className="adm-act-btns">
            {data.canUpdate && (
              <Button type="button" variant="outline" size="sm" onClick={onRetryUpdate}>Try again</Button>
            )}
            {progress.log.length > 0 && (
              <Button type="button" variant={stoppedBeforePause ? 'ghost' : 'outline'} size="sm" onClick={onToggleLog}>
                {showLog ? 'Hide log' : 'Show log'}
              </Button>
            )}
          </div>
          {progress.steps.length > 0 && <StepList steps={progress.steps} />}
          {showLog && progress.log.length > 0 && <pre className="adm-log" tabIndex={0}>{progress.log.join('\n')}</pre>}
        </div>
      )
    }

    if (progress?.state === 'rollback-failed') {
      return (
        <div className="adm-act">
          <span className="adm-status is-danger" role="alert">
            <i aria-hidden="true" />
            {isServerInstall ? 'Zentra needs help on the server.' : 'The update failed, and so did the rollback.'}
          </span>
          <p className="adm-act-lead">
            {isServerInstall
              ? 'Your backup is safe. On the server, run:'
              : (progress.message || 'Zentra may not start. Restore it by hand on the server.')}
          </p>
          {isServerInstall && (
            <div className="mt-3">
              <CopyTextField label="command" value="sudo zentra update repair" />
            </div>
          )}
          {progress.log.length > 0 && (
            <div className="adm-act-btns">
              <Button type="button" variant="outline" size="sm" onClick={onToggleLog}>
                {showLog ? 'Hide log' : 'Show log'}
              </Button>
            </div>
          )}
          {showLog && progress.log.length > 0 && <pre className="adm-log" tabIndex={0}>{progress.log.join('\n')}</pre>}
        </div>
      )
    }

    if (isWaiting && isServerInstall) {
      if (waitingSilent) {
        return (
          <div className="adm-act" role="status" aria-live="polite">
            <span className="adm-status is-warn"><i aria-hidden="true" />The update hasn’t started.</span>
            <p className="adm-act-lead">Nothing was changed. On the server, run:</p>
            <div className="mt-3">
              <CopyTextField label="command" value="sudo zentra status" />
            </div>
            {cancelError && <p className="adm-field-error" role="alert">{cancelError}</p>}
            <div className="adm-act-btns">
              <Button type="button" variant="outline" size="sm" disabled={cancelling} onClick={onKeepWaiting}>Keep waiting</Button>
              <Button type="button" variant="ghost" size="sm" disabled={cancelling} onClick={onCancelUpdate}>
                {cancelling ? 'Cancelling…' : 'Cancel the update'}
              </Button>
            </div>
          </div>
        )
      }
      return (
        <div className="adm-act" role="status" aria-live="polite">
          <span className="adm-status"><i aria-hidden="true" />Starting the update…</span>
          <p className="adm-act-lead">Waiting for the server update helper to begin.</p>
        </div>
      )
    }

    if (isServerInstall && !progress?.paused && progress?.state === 'running') {
      const runningStep = progress.steps.find((step) => step.state === 'running')
      return (
        <div className="adm-act" role="status" aria-live="polite">
          <span className="adm-status"><i aria-hidden="true" />Getting v{activeJob.to} ready</span>
          {runningStep && (
            <p className="adm-act-lead">
              {runningStep.label}{runningStep.detail ? `: ${runningStep.detail}` : ''}
            </p>
          )}
          <p className="adm-act-lead">You can keep working. Zentra pauses when the download is done.</p>
          {progress.steps.length > 0 && <StepList steps={progress.steps} />}
        </div>
      )
    }

    return (
      <div className="adm-act" role="status" aria-live="polite">
        <span className="adm-status"><i aria-hidden="true" />Updating to v{activeJob.to}</span>
        <p className="adm-act-lead">Zentra stops in a moment. This page reconnects by itself.</p>
        {progress?.steps && progress.steps.length > 0 && <StepList steps={progress.steps} />}
      </div>
    )
  }

  if (!data.enabled) {
    return (
      <div className="adm-act">
        <span className="adm-status"><i aria-hidden="true" />Update checks are off</span>
        <p className="adm-act-lead">
          They are turned off in the server settings with <code className="adm-code">UPDATE_CHECK=false</code>. Install updates on the server instead.
        </p>
      </div>
    )
  }

  if (data.checkError) {
    return (
      <div className="adm-act">
        <span className="adm-status is-danger" role="alert"><i aria-hidden="true" />Couldn’t check for new releases.</span>
        <p className="adm-act-lead">
          {data.checkedAt ? `Last checked ${formatDateTime(data.checkedAt)}. ` : ''}{data.checkError}
        </p>
        <div className="adm-act-btns">
          <Button type="button" variant="outline" size="sm" disabled={checking} onClick={onCheckAgain}>
            {checking ? 'Checking…' : 'Try again'}
          </Button>
        </div>
      </div>
    )
  }

  if (data.updateAvailable && !data.canUpdate) {
    if (isServerInstall) {
      return (
        <div className="adm-act">
          <span className="adm-status is-warn"><i aria-hidden="true" />Update on the server.</span>
          <p className="adm-act-lead">{data.blockedReason || 'Run this command on the server:'}</p>
          <div className="mt-3">
            <CopyTextField label="command" value={data.manualSteps[0] || 'sudo zentra update'} />
          </div>
          {data.latest && <div className="adm-act-btns"><Button type="button" variant="outline" size="sm" onClick={onOpenDialog}>Review changes</Button></div>}
        </div>
      )
    }
    if (data.blockedReason) {
      return (
        <div className="adm-act">
          <span className="adm-status is-warn"><i aria-hidden="true" />Can’t update from here</span>
          <p className="adm-act-lead">{data.blockedReason}{data.manualSteps.length > 0 ? ' To update by hand:' : ''}</p>
          {data.manualSteps.length > 0 && (
            <ol className="adm-manual">
              {data.manualSteps.map((step) => (
                <li key={step}><code className="adm-code">{step}</code></li>
              ))}
            </ol>
          )}
          {data.latest && <div className="adm-act-btns"><Button type="button" variant="outline" size="sm" onClick={onOpenDialog}>Review changes</Button></div>}
        </div>
      )
    }
  }

  if (data.updateAvailable && data.latest) {
    return (
      <div className="adm-act">
        <span className="adm-status is-ok"><i aria-hidden="true" />v{data.latest.version} is ready to install</span>
        <p className="adm-act-lead">
          {data.releasesBehind === 1
            ? 'One release since yours. Zentra backs up the database before installing.'
            : `${data.releasesBehind} releases since yours. Zentra backs up the database before installing.`}
        </p>
        {data.canUpdate && (
          <div className="adm-act-btns">
            <Button type="button" className="settings-button settings-button-primary settings-button-sm" onClick={onOpenDialog}>
              Update to v{data.latest.version}…
            </Button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="adm-act">
      <span className="adm-status is-ok"><i aria-hidden="true" />You have the latest release.</span>
      <p className="adm-act-lead">v{data.currentVersion} is the newest release on GitHub.</p>
    </div>
  )
}

function StepList({ steps }: { steps: UpdateProgress['steps'] }) {
  return (
    <ol className="adm-steps">
      {steps.map((step) => (
        <li key={step.id} className={`is-${step.state}`}>
          {step.state === 'done'
            ? <Check aria-hidden="true" strokeWidth={2} />
            : step.state === 'running'
              ? <LoaderCircle aria-hidden="true" strokeWidth={2} />
              : step.state === 'failed'
                ? <XCircle aria-hidden="true" strokeWidth={2} />
                : <span className="adm-step-dot" aria-hidden="true" />}
          <span>{step.label}{step.detail ? `: ${step.detail}` : ''}</span>
          <span className="sr-only">: {step.state}</span>
        </li>
      ))}
    </ol>
  )
}
