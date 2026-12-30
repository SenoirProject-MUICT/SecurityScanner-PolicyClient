import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useCopyText } from '@/libs/hooks/use-copy-text'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { CopySelectionDialog } from '@/components/ui/copy-selection'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { ArrowLeft, Check, ChevronRight, CopyPlus, Ellipsis, Fingerprint, Link2, Pencil, Send, Trash2, Upload, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { PolicyDocument } from '@/components/policy-document'
import { PolicySpine } from '@/components/policy-spine'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { Policy, PolicyApprovalEvent, PolicyReadConfirmationsReport, PolicyReadConfirmResult } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import type { PolicyStatusView } from '@/libs/policies/status-view'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import type { WorkspaceMember } from '@/libs/workspaces/types'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './policy-detail.css'

export type PolicyStatusBarProps = Pick<PolicyDetailProps, 'policy' | 'view' | 'offline' | 'isStatusUpdating' | 'isBusy' | 'announcement' | 'onEdit' | 'onToggle' | 'onPublish' | 'onSubmit' | 'onApprove' | 'onReject' | 'onRetrySettings'>
export type PolicyDetailProps = {
  policy: Policy
  policies: Policy[]
  members: WorkspaceMember[]
  view: PolicyStatusView
  events: PolicyApprovalEvent[]
  historyLoading: boolean
  historyError: string
  currentUserId: string
  initialExpanded?: boolean
  canEdit: boolean
  canDelete: boolean
  canManageReadConfirmation?: boolean
  readReport?: PolicyReadConfirmationsReport
  readReportLoading?: boolean
  readReportError?: boolean
  isReadSettingUpdating?: boolean
  onSetReadConfirmation?: (required: boolean) => void
  onOpenReaders?: () => void
  offline: boolean
  isStatusUpdating: boolean
  isBusy: boolean
  announcement: string
  onEdit: () => void
  /** Missing for people who can't create policies. */
  onDuplicate?: () => void
  onDelete: () => void
  onToggle: (checked: boolean) => void
  onPublish: () => void
  onSubmit: () => void
  onApprove: () => void
  onReject: () => void
  onRetrySettings: () => void
  onRetryHistory: () => void
  onConfirmRead?: (policyId: string, expectedVersion: number) => Promise<PolicyReadConfirmResult>
  onRefreshPolicies?: () => Promise<Policy[] | undefined>
}

export function PolicyDetail(props: PolicyDetailProps) {
  const { t } = useTranslation('policies')
  const { policy, policies, members, view, events, historyLoading, historyError, currentUserId, initialExpanded, canEdit, canDelete, offline } = props
  const displayName = formatPolicyDisplayName(policy.name)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const isPhone = useIsMobile()
  const idText = useRef<HTMLElement>(null)
  const idCopy = useCopyText({ target: idText, onCopyChange: (copied) => { if (copied) toast.success(t('policyDetail.common.policyIdCopied')) } })
  const menuIdCopy = useCopyText({ onCopyChange: (copied) => { if (copied) toast.success(t('policyDetail.common.policyIdCopied')) } })
  const linkCopy = useCopyText({ onCopyChange: (copied) => { if (copied) toast.success(t('policyDetail.common.linkCopied')) } })
  function copyValue(kind: 'link' | 'id') {
    if (kind === 'link') void linkCopy.copy(window.location.href)
    else void menuIdCopy.copy(policy.id)
  }
  const disabled = offline || props.isBusy
  const hasDockAction =
    view.control.kind === 'decide' ||
    view.control.kind === 'submit' ||
    view.control.kind === 'publish' ||
    view.control.kind === 'edit-dates'

  const spineProps = {
    policy,
    view,
    events,
    historyLoading,
    historyError,
    currentUserId,
    canEdit,
    canManageReadConfirmation: props.canManageReadConfirmation,
    readReport: props.readReport,
    readReportLoading: props.readReportLoading,
    readReportError: props.readReportError,
    isReadSettingUpdating: props.isReadSettingUpdating,
    onSetReadConfirmation: props.onSetReadConfirmation,
    onOpenReaders: props.onOpenReaders,
    offline,
    isStatusUpdating: props.isStatusUpdating,
    isBusy: props.isBusy,
    announcement: props.announcement,
    onEdit: props.onEdit,
    onToggle: props.onToggle,
    onPublish: props.onPublish,
    onSubmit: props.onSubmit,
    onApprove: props.onApprove,
    onReject: props.onReject,
    onRetrySettings: props.onRetrySettings,
    onRetryHistory: props.onRetryHistory,
    onCopyId: () => void idCopy.copy(policy.id),
    policyIdTarget: idText,
    selectPolicyId: idCopy.selectMode,
    policyIdSelected: idCopy.selected,
  }

  return (
    <div className={`policy-page${hasDockAction ? ' has-phone-dock' : ''}`}>
      {linkCopy.dialogValue !== null && <CopySelectionDialog value={linkCopy.dialogValue} label={t('policyDetail.common.linkLower')} title={t('policyDetail.common.linkToPolicy')} onClose={linkCopy.closeDialog} />}
      {idCopy.dialogValue !== null && <CopySelectionDialog value={idCopy.dialogValue} label={t('policyDetail.common.policyIdLower')} title={t('policyDetail.common.policyId')} onClose={idCopy.closeDialog} />}
      {menuIdCopy.dialogValue !== null && <CopySelectionDialog value={menuIdCopy.dialogValue} label={t('policyDetail.common.policyIdLower')} title={t('policyDetail.common.policyId')} onClose={menuIdCopy.closeDialog} />}
      {offline && (
        <div className="policy-offline" role="status">
          <WifiOff aria-hidden="true" />
          {t('policyDetail.common.offlineLast')}
        </div>
      )}

      <header className="policy-topbar">
        <div className="policy-topbar-crumb">
          {isPhone ? (
            <Link to={withWorkspaceId('/policies', workspaceId)} className="policy-topbar-back" aria-label={t('policyDetail.common.backToPolicies')}>
              <ArrowLeft aria-hidden="true" />
              <span>{t('title')}</span>
            </Link>
          ) : (
            <>
              <Link to={withWorkspaceId('/policies', workspaceId)}>{t('title')}</Link>
              <ChevronRight className="policy-topbar-sep" aria-hidden="true" />
              <span className="policy-topbar-title" title={displayName}>{displayName}</span>
            </>
          )}
        </div>
        <div className="policy-topbar-actions">
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              className="policy-edit"
              disabled={offline}
              onClick={props.onEdit}
              aria-label={isPhone ? t('policyDetail.common.edit') : undefined}
            >
              <Pencil data-icon={isPhone ? undefined : 'inline-start'} aria-hidden="true" />
              {!isPhone && t('policyDetail.common.edit')}
            </Button>
          )}
          <MoreMenu canDelete={canDelete} offline={offline} policy={policy} onCopy={copyValue} showLink={linkCopy.selectMode} showId={menuIdCopy.selectMode} onDuplicate={props.onDuplicate} onDelete={props.onDelete} />
        </div>
      </header>

      <div className="policy-dgrid">
        {!isPhone && (
          <aside className="policy-spine-col" aria-label={t('policyDetail.common.lifecycle')}>
            <PolicySpine {...spineProps} showNow showNodeActions showFacts />
          </aside>
        )}

        <PolicyDocument
          policy={policy}
          policies={policies}
          members={members}
          view={view}
          canEdit={canEdit}
          offline={offline}
          initialExpanded={initialExpanded}
          onEdit={props.onEdit}
          onConfirmRead={props.onConfirmRead}
          onRefreshPolicies={props.onRefreshPolicies}
          mobileTimeline={
            isPhone ? (
              <PolicySpine
                {...spineProps}
                id="policy-timeline"
                showNow={view.control.kind === 'switch' || view.control.kind === 'retry'}
                showNodeActions={false}
                showFacts
              />
            ) : undefined
          }
        />
      </div>

      {isPhone && hasDockAction && createPortal(
        <div className="policy-phone-dock" role="region" aria-label={t('policyDetail.common.policyActions')}>
          {view.control.kind === 'decide' && (
            <>
              <Button variant="outline" className="approval-reject" disabled={disabled} onClick={props.onReject}>
                {t('policyDetail.common.rejectEllipsis')}
              </Button>
              <Button
                className="primary-action"
                disabled={disabled}
                aria-disabled={!view.control.canApprove || undefined}
                aria-describedby={view.control.canApprove ? undefined : 'policy-status-description'}
                onClick={view.control.canApprove ? props.onApprove : undefined}
              >
                <Check data-icon="inline-start" aria-hidden="true" />
                {t('policyDetail.common.approveVersion', { version: policy.version })}
              </Button>
            </>
          )}
          {view.control.kind === 'submit' && (
            <Button className="primary-action" disabled={disabled} onClick={props.onSubmit}>
              {view.state === 'rejected' ? <Pencil data-icon="inline-start" aria-hidden="true" /> : <Send data-icon="inline-start" aria-hidden="true" />}
              {view.control.label}
            </Button>
          )}
          {view.control.kind === 'publish' && (
            <Button className="primary-action" disabled={disabled} onClick={props.onPublish}>
              <Upload data-icon="inline-start" aria-hidden="true" />
              {t('policyDetail.common.publish')}
            </Button>
          )}
          {view.control.kind === 'edit-dates' && (
            <Button variant="outline" disabled={disabled} onClick={props.onEdit}>
              {t('policyDetail.common.editDates')}
            </Button>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}

function MoreMenu({ policy, canDelete, offline, onCopy, showLink, showId, onDuplicate, onDelete }: { policy: Policy; canDelete: boolean; offline: boolean; onCopy: (kind: 'link' | 'id') => void; showLink: boolean; showId: boolean; onDuplicate?: () => void; onDelete: () => void }) {
  const { t } = useTranslation('policies')
  const isPhone = useIsMobile()
  const [open, setOpen] = useState(false)
  const trigger = <Button variant="outline" size="icon-sm" className="policy-more" aria-label={t('policyDetail.common.moreActions')} title={t('policyDetail.common.moreActions')} onClick={isPhone ? () => setOpen(true) : undefined}><Ellipsis /></Button>
  if (isPhone) return <>
    {trigger}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="policy-detail-sheet">
        <div className="policy-actions-handle" aria-hidden="true" data-sheet-grab="" />
        <SheetTitle className="policy-actions-title">{t('policyDetail.common.moreActions')}</SheetTitle>
        <SheetDescription className="sr-only">{t('policyDetail.menu.actionsFor', { name: policy.name })}</SheetDescription>
        <div className="policy-actions-rows">
          <button type="button" className="policy-sheet-row" onClick={() => { setOpen(false); onCopy('link') }}><Link2 aria-hidden="true" />{showLink ? t('policyDetail.common.showLink') : t('policyDetail.common.copyLink')}</button>
          <button type="button" className="policy-sheet-row" onClick={() => { setOpen(false); onCopy('id') }}><Fingerprint aria-hidden="true" />{showId ? t('policyDetail.common.showPolicyId') : t('policyDetail.common.copyPolicyId')}</button>
          {onDuplicate && <button type="button" className="policy-sheet-row" onClick={() => { setOpen(false); onDuplicate() }}><CopyPlus aria-hidden="true" />{t('policyDetail.common.duplicateAsDraft')}</button>}
          {canDelete && <button type="button" className="policy-sheet-row is-danger" disabled={offline} onClick={() => { setOpen(false); onDelete() }}><Trash2 aria-hidden="true" />{t('policyDetail.common.removePolicyEllipsis')}</button>}
        </div>
      </SheetContent>
    </Sheet>
  </>
  return <DropdownMenu>
    <DropdownMenuTrigger render={trigger} />
    <DropdownMenuContent align="end">
      <DropdownMenuItem onClick={() => onCopy('link')}><Link2 aria-hidden="true" />{showLink ? t('policyDetail.common.showLink') : t('policyDetail.common.copyLink')}</DropdownMenuItem>
      <DropdownMenuItem onClick={() => onCopy('id')}><Fingerprint aria-hidden="true" />{showId ? t('policyDetail.common.showPolicyId') : t('policyDetail.common.copyPolicyId')}</DropdownMenuItem>
      {onDuplicate && <DropdownMenuItem onClick={onDuplicate}><CopyPlus aria-hidden="true" />{t('policyDetail.common.duplicateAsDraft')}</DropdownMenuItem>}
      {canDelete && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" disabled={offline} onClick={onDelete}><Trash2 aria-hidden="true" />{t('policyDetail.common.removePolicyEllipsis')}</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>
}

/** Kept for visual story coverage (`visual/stories/composites.tsx`). */
export function PolicyStatusBar({ policy, view, offline, isStatusUpdating, isBusy, announcement, onEdit, onToggle, onPublish, onSubmit, onApprove, onReject, onRetrySettings }: PolicyStatusBarProps) {
  const { t } = useTranslation('policies')
  const { control } = view
  const disabled = offline || isBusy
  const saving = isStatusUpdating
  const title = saving ? (policy.status === 'active' ? t('policyDetail.common.turningOff') : t('policyDetail.common.turningOn')) : view.title
  const showLoading = useLoadingIndicator(control.kind === 'loading')
  if (control.kind === 'loading' || showLoading) return <section className="policy-bar" id="policy-status" tabIndex={-1} aria-label={t('policyDetail.statusBar.approvalStatus')}>
    <LoadingStatus visible={showLoading} className="policy-status-skeleton" label={t('policyDetail.statusBar.loadingReviewSetting')}><Skeleton className="h-3.5 w-40" /><Skeleton className="h-3 w-full max-w-[420px]" /></LoadingStatus>
  </section>
  return <section className="policy-bar" id="policy-status" tabIndex={-1} aria-labelledby="policy-status-title" data-state={view.state}>
    <span className="sr-only" aria-live="polite" role="status">{announcement}</span>
    <div className="policy-status-copy" role={control.kind === 'retry' ? 'alert' : undefined}>
      <h2 id="policy-status-title" key={title}>{title}</h2>
      <p id="policy-status-description" key={view.description}>{view.description}</p>
      {view.note && <p className="policy-status-note"><b>{view.note.author}:</b> {view.note.text}</p>}
      {offline && <p className="policy-status-offline">{t('policyDetail.common.offlinePaused')}</p>}
    </div>
    <div className="policy-status-control">
      {control.kind === 'switch' && <Switch checked={saving ? policy.status !== 'active' : control.checked} disabled={disabled} aria-label={t('status.view.appliesToAi')} aria-describedby="policy-status-description" onCheckedChange={onToggle} />}
      {control.kind === 'edit-dates' && <Button variant="outline" disabled={disabled} onClick={onEdit}>{t('policyDetail.common.editDates')}</Button>}
      {control.kind === 'publish' && <Button size="page" className="primary-action" disabled={disabled} onClick={onPublish}><Upload data-icon="inline-start" /> {t('policyDetail.common.publish')}</Button>}
      {control.kind === 'submit' && <Button size="page" className="primary-action" disabled={disabled} onClick={onSubmit}><Send data-icon="inline-start" /> {control.label}</Button>}
      {control.kind === 'retry' && <Button variant="outline" onClick={onRetrySettings}>{t('policyDetail.common.tryAgain')}</Button>}
      {control.kind === 'decide' && <div className="policy-status-buttons">
        <Button variant="outline" className="approval-reject" disabled={disabled} onClick={onReject}>{t('policyDetail.common.rejectEllipsis')}</Button>
        <Button className="primary-action" disabled={disabled} aria-disabled={!control.canApprove || undefined} aria-describedby={control.canApprove ? undefined : 'policy-status-description'} onClick={control.canApprove ? onApprove : undefined}><Check data-icon="inline-start" /> {t('policyDetail.common.approveEllipsis')}</Button>
      </div>}
    </div>
  </section>
}

/** Skeleton matching the spine-left, document-right layout so nothing jumps when data arrives. */
export function PolicyDetailSkeleton({ visible }: { visible: boolean }) {
  const { t } = useTranslation('policies')
  return (
    <div className="policy-page" aria-busy="true">
      <LoadingStatus visible={visible} className="policy-page-skeleton" label={t('policyDetail.common.loadingPolicy')}>
        <div className="policy-topbar">
          <div className="policy-topbar-crumb"><Skeleton className="h-4 w-56 max-w-full" /></div>
          <div className="policy-topbar-actions"><Skeleton className="h-8 w-[68px]" /><Skeleton className="size-8" /></div>
        </div>
        <div className="policy-dgrid">
          <aside className="policy-spine-col policy-spine-col-skeleton" aria-hidden="true">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="mt-2 h-4 w-full max-w-[240px]" />
            <div className="mt-6 grid gap-4">
              {[0, 1, 2].map((item) => (
                <div key={item} className="policy-spine-skeleton-row">
                  <Skeleton className="size-2.5 rounded-full" />
                  <div className="grid gap-1.5">
                    <Skeleton className="h-3.5 w-4/5" />
                    <Skeleton className="h-3 w-2/5" />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-8 grid gap-2">
              <Skeleton className="h-3 w-16" />
              <div className="flex gap-1.5"><Skeleton className="h-5 w-16 rounded-full" /><Skeleton className="h-5 w-20 rounded-full" /></div>
            </div>
          </aside>
          <div className="policy-docu">
            <Skeleton className="h-8 w-4/5 max-w-[560px]" />
            <div className="mt-5 flex items-center gap-2.5">
              <Skeleton className="size-9 rounded-full" />
              <div className="grid gap-1.5"><Skeleton className="h-3.5 w-40" /><Skeleton className="h-3 w-52" /></div>
            </div>
            <div className="mt-8 grid gap-3">
              <Skeleton className="h-4 w-full max-w-[600px]" />
              <Skeleton className="h-4 w-full max-w-[560px]" />
              <Skeleton className="h-4 w-full max-w-[580px]" />
              <Skeleton className="h-4 w-3/5" />
            </div>
          </div>
        </div>
      </LoadingStatus>
    </div>
  )
}
