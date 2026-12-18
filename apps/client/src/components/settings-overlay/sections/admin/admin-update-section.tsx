import { useEffect, useState } from 'react'
import { Check, ExternalLink, LoaderCircle, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { UpdateDialog } from '@/components/update-dialog'
import { useOpenSettings } from '@/components/shell/open-settings'
import { formatDateTime, formatLongDate, formatShortDate, formatTimeOnly } from '@/libs/platform/format'
import { safeHttpsUrl } from '@/libs/platform/urls'
import {
  isForbiddenError,
  useCheckPlatformUpdate,
  usePlatformUpdate,
  useStartPlatformUpdate,
} from '@/libs/platform/hooks'
import type { PlatformUpdateInfo } from '@/libs/platform/types'
import { getUpdateProgress, type UpdateInfo, type UpdateJob, type UpdateProgress } from '@/libs/updates/api'
import { useUpdateStore } from '@/stores/update-store'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'

const POLL_MS = 1500

function toDialogInfo(info: PlatformUpdateInfo): UpdateInfo {
  return {
    currentVersion: info.currentVersion,
    enabled: info.enabled,
    latest: info.latest
      ? {
        tag: info.latest.tag,
        version: info.latest.version,
        notes: '',
        url: info.latest.url,
        publishedAt: info.latest.publishedAt,
        hasMigrations: false,
        breaking: false,
      }
      : null,
    releases: [],
    releasesUrl: info.latest?.url ?? '',
    updateAvailable: info.updateAvailable,
    canUpdate: info.canUpdate,
    blockedReason: info.blockedReason,
    manualSteps: info.manualSteps,
    checkError: info.checkError,
  }
}

export default function AdminUpdateSection() {
  const section = sectionById('admin-update')
  const query = usePlatformUpdate()
  const checkMutation = useCheckPlatformUpdate()
  const startMutation = useStartPlatformUpdate()
  const openSettings = useOpenSettings()
  const beginUpdateGate = useUpdateStore((state) => state.begin)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [startedJob, setStartedJob] = useState<UpdateJob | null>(null)
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [showLog, setShowLog] = useState(false)
  const [checkErrorInline, setCheckErrorInline] = useState<string | null>(null)

  const data = query.data
  const activeJob: UpdateJob | null = startedJob ?? (
    data?.job
      ? { token: data.job.token, from: data.currentVersion, to: data.job.to }
      : null
  )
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
        if (next.state === 'restarting') {
          beginUpdateGate(activeJob)
          return
        }
        if (next.state === 'succeeded' || next.state === 'failed' || next.state === 'rollback-failed') {
          return
        }
      } catch {
        // Ignore transient errors while the updater starts writing status.json.
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [activeJob, isFinished, beginUpdateGate])

  if (query.isError && isForbiddenError(query.error)) {
    return <AdminLostAccess />
  }

  async function handleCheckNow() {
    setCheckErrorInline(null)
    try {
      await checkMutation.mutateAsync()
    } catch (error) {
      if (!isForbiddenError(error)) {
        setCheckErrorInline(error instanceof Error ? error.message : 'Couldn’t check GitHub for releases.')
      }
    }
  }

  function handleRetryUpdate() {
    setStartedJob(null)
    setProgress(null)
    setShowLog(false)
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
            activeJob={activeJob}
            progress={progress}
            showLog={showLog}
            checking={checkMutation.isPending}
            onToggleLog={() => setShowLog((prev) => !prev)}
            onCheckAgain={() => void handleCheckNow()}
            onOpenDialog={() => setDialogOpen(true)}
            onRetryUpdate={handleRetryUpdate}
            onOpenWhatsNew={() => openSettings('whats-new')}
          />
        </div>

        {data.latest && (
          <UpdateDialog
            info={toDialogInfo(data)}
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            releasesBehind={data.releasesBehind}
            aboveSettings
            start={(version) => startMutation.mutateAsync(version)}
            onStarted={(job) => {
              setProgress(null)
              setShowLog(false)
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
  activeJob,
  progress,
  showLog,
  checking,
  onToggleLog,
  onCheckAgain,
  onOpenDialog,
  onRetryUpdate,
  onOpenWhatsNew,
}: {
  data: PlatformUpdateInfo
  activeJob: UpdateJob | null
  progress: UpdateProgress | null
  showLog: boolean
  checking: boolean
  onToggleLog: () => void
  onCheckAgain: () => void
  onOpenDialog: () => void
  onRetryUpdate: () => void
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
      return (
        <div className="adm-act">
          <span className="adm-status is-danger" role="alert"><i aria-hidden="true" />The update to v{progress.to} failed. Zentra is back on v{progress.from}.</span>
          <p className="adm-act-lead">{progress.message || 'Nothing was lost. The database was restored from the backup taken before the update.'}</p>
          <div className="adm-act-btns">
            {progress.log.length > 0 && (
              <Button type="button" variant="outline" size="sm" onClick={onToggleLog}>
                {showLog ? 'Hide log' : 'Show log'}
              </Button>
            )}
            {data.canUpdate && (
              <Button type="button" variant="ghost" size="sm" onClick={onRetryUpdate}>Try again</Button>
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
          <span className="adm-status is-danger" role="alert"><i aria-hidden="true" />The update failed, and so did the rollback.</span>
          <p className="adm-act-lead">{progress.message || 'Zentra may not start. Restore it by hand on the server.'}</p>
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
        <span className="adm-status is-danger" role="alert"><i aria-hidden="true" />Couldn’t check GitHub for releases.</span>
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

  if (data.updateAvailable && !data.canUpdate && data.blockedReason) {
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
      </div>
    )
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
          <span>{step.label}</span>
          <span className="sr-only">: {step.state}</span>
        </li>
      ))}
    </ol>
  )
}
