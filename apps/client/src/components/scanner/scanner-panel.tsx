import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { AlertCircle, Settings2 } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { formatRelative } from '@/libs/repositories/format'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { useSetupPullRequest } from '@/libs/scanner-setup/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useScannerStatus, useTestConnection } from '@/libs/scanner/hooks'
import type { RepositoryScannerStatus, ScannerRepository } from '@/libs/scanner'
import { ScannerChecklist } from './scanner-checklist'
import { pageHeading, problemActions, problemText } from './scanner-copy'
import { ScannerSettingsSheet } from './scanner-settings-sheet'

/** The Scanner tab of a repository: the status as the heading, the checklist as its explanation. */
export function ScannerPanel({ repository }: { repository: ScannerRepository }) {
  const { t } = useTranslation('reviews')
  const { status, isLoading, error, refetch } = useScannerStatus(repository)
  const { role } = useWorkspacePermissions()
  const canEdit = role === 'owner' || role === 'security_admin'
  const [settingsOpen, setSettingsOpen] = useState(false)
  const navigate = useNavigate()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const setup = useSetupPullRequest(repository, canEdit)

  const showLoading = useLoadingIndicator(isLoading)
  if (isLoading || showLoading) return <LoadingStatus visible={showLoading} label={t('scanner.panel.loading')} className="flex flex-col gap-3"><Skeleton className="h-7 w-64" /><Skeleton className="h-4 w-96 max-w-full" />{[0, 1, 2].map((item) => <Skeleton key={item} className="h-14 w-full" />)}</LoadingStatus>
  if (!status) return <Alert variant="destructive"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error || t('scanner.panel.loadFailed')}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>{t('repositories.tryAgain')}</Button></AlertDescription></Alert>

  const settings = <ScannerSettingsSheet repository={repository} open={settingsOpen} onOpenChange={setSettingsOpen} canEdit={canEdit} />
  if (status.status === 'not_set_up') return <>
    <StateView kind="empty" size="section" title={pageHeading(status).title}
      description={canEdit ? t('scanner.panel.setupCanEdit') : t('scanner.panel.setupAskAdmin')}
      action={canEdit ? { label: setup.pullRequest ? t('scanner.panel.viewSetupPr') : t('scanner.panel.setupForMe'), disabled: setup.isLoading, onClick: () => void navigate(withWorkspaceId(`/repositories/${repository.id}/scanner-setup`, workspaceId)) } : undefined} />
    <div className="flex justify-center"><Button variant="ghost" className="max-sm:h-11" onClick={() => setSettingsOpen(true)}><Settings2 aria-hidden="true" />{t('scanner.panel.settings')}</Button></div>
    {settings}
  </>
  return <Details repository={repository} status={status} onSettings={() => setSettingsOpen(true)} settings={settings} />
}

function Details({ repository, status, onSettings, settings }: { repository: ScannerRepository; status: RepositoryScannerStatus; onSettings: () => void; settings: React.ReactNode }) {
  const { t } = useTranslation('reviews')
  const { result, test, isTesting, error, retryAfter } = useTestConnection(repository)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const updatePath = withWorkspaceId(`/repositories/${repository.id}/scanner-setup`, workspaceId)
  const { title, sentence } = pageHeading(status)
  const lastRun = status.last_run?.completed_at
  const label = isTesting ? t('scanner.panel.testing') : retryAfter > 0 ? t('scanner.panel.testAgainIn', { seconds: retryAfter }) : result ? t('scanner.panel.testAgain') : t('scanner.panel.testConnection')

  return <section aria-label={t('scanner.panel.aria')}>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <h2 className="text-xl font-medium">{title}</h2>
        <p className="mt-1 max-w-[62ch] text-muted-foreground">{sentence}{lastRun && <> {t('scanner.panel.lastScan', { when: formatRelative(lastRun) })}</>}</p>
        {status.scanner_version && <p className="mt-1 text-xs text-muted-foreground">{t('scanner.panel.version', { version: status.scanner_version })}{status.pinned_sha && <> {t('scanner.panel.pinnedTo')} <code className="font-mono">{status.pinned_sha}</code></>}{status.workflow_path && <> · <code className="font-mono [overflow-wrap:anywhere]">{status.workflow_path}</code></>}</p>}
      </div>
      <div className="flex shrink-0 flex-col gap-1 sm:items-end">
        <div className="flex gap-2">
          <Button variant="outline" className="max-sm:h-11 max-sm:flex-1" onClick={onSettings}><Settings2 aria-hidden="true" />{t('scanner.panel.settings')}</Button>
          <Button className="max-sm:h-11 max-sm:flex-1" disabled={isTesting || retryAfter > 0} onClick={() => test()}><ButtonSpinner active={isTesting} />{label}</Button>
        </div>
        {result && <span className="text-xs text-muted-foreground">{t('scanner.panel.tested', { when: formatRelative(result.checked_at) })}</span>}
      </div>
    </div>
    {status.workflow_outdated && <p className="mt-3 text-muted-foreground">{t('scanner.panel.outdated')} <Button variant="link" className="h-auto px-0 max-sm:min-h-11" nativeButton={false} render={<Link role="link" to={updatePath} />}>{t('securityReviews.delivery.updateWorkflow')}</Button></p>}
    {error && <p role="alert" className="mt-3 text-[var(--danger-text)]">{error}</p>}
    <div className="mt-6">
      {result ? <ScannerChecklist steps={result.steps} /> : status.problems.length > 0 && <ProblemList problems={status.problems} />}
    </div>
    {settings}
  </section>
}

function ProblemList({ problems }: { problems: RepositoryScannerStatus['problems'] }) {
  const { t } = useTranslation('reviews')
  return <ul aria-label={t('scanner.panel.needsFixing')} className="divide-y divide-[var(--border-subtle)]">
    {problems.map((problem) => {
      const actions = problemActions(problem)
      return <li key={problem.code} className="py-3">
        <p className="max-w-[68ch] [overflow-wrap:anywhere]">{problemText(problem)}</p>
        {actions.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{actions.map((action, index) =>
          <Button key={action.key} size="sm" variant={index === 0 ? 'default' : 'outline'} className="max-sm:h-11" nativeButton={false} render={<a role="link" href={action.href} target="_blank" rel="noreferrer" />}>{action.label}</Button>)}</div>}
      </li>
    })}
  </ul>
}
