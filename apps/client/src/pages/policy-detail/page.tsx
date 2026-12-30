import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { toast } from 'sonner'
import { TriangleAlert } from 'lucide-react'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { PolicyDetail, PolicyDetailSkeleton } from '@/components/policy-detail'
import { StateView } from '@/components/state-view/state-view'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getPolicyStatusView } from '@/libs/policies/status-view'
import { PolicyDuplicateDialog } from '@/components/policy-duplicate-dialog'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { PolicyReadersSheet } from '@/components/policy-readers-sheet'
import { refreshReadConfirmationsReport, usePolicies, usePolicyHistory, usePolicyReadConfirmations } from '@/libs/policies/hooks'
import { readConfirmationVersion } from '@/libs/policies/read-confirmation'
import { useWorkspaceMembers, useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canChangePolicyStatus, canCreatePolicy, canDeletePolicies, canWritePolicies } from '@/libs/workspaces/permissions'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { Policy, PolicyDraftInput, PolicyToggleStatus } from '@/libs/policies'

type Decision = 'submit' | 'approve' | 'reject'

export function PolicyDetailPage() {
  const { t, i18n } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const decisionCopy: Record<Decision, { title: string; description: string; label: string; placeholder: string; confirm: string }> = {
    submit: { title: t('policyDetail.decision.submit.title'), description: t('policyDetail.decision.submit.description'), label: t('policyDetail.decision.submit.label'), placeholder: t('policyDetail.decision.submit.placeholder'), confirm: t('policyDetail.decision.submit.confirm') },
    approve: { title: t('policyDetail.decision.approve.title'), description: t('policyDetail.decision.approve.description'), label: t('policyDetail.decision.approve.label'), placeholder: t('policyDetail.decision.approve.placeholder'), confirm: t('policyDetail.decision.approve.confirm') },
    reject: { title: t('policyDetail.decision.reject.title'), description: t('policyDetail.decision.reject.description'), label: t('policyDetail.decision.reject.label'), placeholder: t('policyDetail.decision.reject.placeholder'), confirm: t('policyDetail.decision.reject.confirm') },
  }
  const { policyId } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useWorkspaceNavigate()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role } = useWorkspaceRole()
  const { members } = useWorkspaceMembers()
  const { policies, isLoading, error, update, remove, setStatus, isStatusUpdating, statusUpdatingPolicyId, publish, submit, approve, reject, confirmRead, setReadConfirmation, isReadSettingUpdating, readSettingPolicyId, refetchPolicies, isWorkflowUpdating } = usePolicies()
  const { reviewStatus, reviewEnabled, refetch: refetchSettings } = useWorkspaceSettings()
  const history = usePolicyHistory(policyId)
  const offline = useOffline()
  const [announcement, setAnnouncement] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  // The policy as it was chosen, so a change of page can never swap in another one's text.
  const [duplicating, setDuplicating] = useState<Policy | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [decision, setDecision] = useState<Decision | null>(null)
  // Outlives `decision`, so the dialog still has its wording while it closes.
  const [shownDecision, setShownDecision] = useState<Decision | null>(null)
  const [decisionVersion, setDecisionVersion] = useState<number | null>(null)
  const [decisionConflict, setDecisionConflict] = useState('')
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState('')
  const [readersOpen, setReadersOpen] = useState(false)
  const decidedRef = useRef(false)
  const policy = policies.find((candidate) => candidate.id === policyId)
  const canEdit = canWritePolicies(role)
  const canDelete = canDeletePolicies(role)
  const canReview = canChangePolicyStatus(role)
  const canCreate = canCreatePolicy(role)
  const canManageReadConfirmation = canReview
  const expectedReadVersion = policy ? readConfirmationVersion(policy) : undefined
  const readConfirmations = usePolicyReadConfirmations(
    policy?.id,
    Boolean(policy && canManageReadConfirmation),
    expectedReadVersion,
  )
  const access = { canReview, canEdit, currentUserId: user?.id ?? '', activeWriterCount: members.filter((member) => canWritePolicies(member.role) && member.status === 'active').length }
  usePageBreadcrumb(policy ? [{ label: t('title'), to: '/policies' }, { label: formatPolicyDisplayName(policy.name) }] : isLoading ? [{ label: t('title'), to: '/policies' }, { label: '', pending: true }] : [{ label: t('title'), to: '/policies' }])
  // Refetch only when the connection comes back, not on first mount, so a fresh cache is kept.
  const wasOffline = useRef(offline)
  useEffect(() => {
    if (wasOffline.current && !offline) {
      void refetchPolicies()
      void history.refetch()
      if (canManageReadConfirmation && policyId && workspaceId) {
        void refreshReadConfirmationsReport(queryClient, workspaceId, policyId)
      }
    }
    wasOffline.current = offline
  }, [offline]) // eslint-disable-line react-hooks/exhaustive-deps

  async function save(input: PolicyDraftInput, signal?: AbortSignal, expectedVersion?: number): Promise<Policy> {
    if (!policy) throw new Error(t('policyDetail.page.notFoundTitle'))
    try {
      const saved = await update(policy.id, input, expectedVersion ?? policy.version)
      const outcome = saved.status === 'pending' && (policy.status !== 'pending' || saved.version !== policy.version)
        ? t('policyDetail.page.submittedForApproval')
        : saved.status === 'active' && policy.status === 'draft'
          ? t('policyDetail.page.published')
          : t('policyDetail.page.updated')
      if (signal?.aborted) {
        // Cancel closed the dialog, but the server already applied the change. Say so instead of hiding it.
        toast.success(t('policyDetail.page.beforeCancel', { outcome }), {
          description: saved.name,
          action: { label: t('policyDetail.page.openPolicy'), onClick: () => navigate(`/policies/${saved.id}`) },
        })
        return saved
      }
      setEditorOpen(false)
      toast.success(outcome, { description: saved.name })
      return saved
    } catch (cause) {
      if (!signal?.aborted) toast.error(t('policyDetail.page.couldNotUpdate'), { description: getMessage(cause, t('policyDetail.common.pleaseTryAgain')) })
      throw cause
    }
  }

  async function refreshPolicies(): Promise<Policy[] | undefined> {
    if (canManageReadConfirmation && policyId && workspaceId) {
      void refreshReadConfirmationsReport(queryClient, workspaceId, policyId)
    }
    const result = await refetchPolicies()
    if (result.isError) throw result.error ?? new Error(t('policyDetail.page.couldNotCheckChanges'))
    return result.data
  }

  async function reloadLatestPolicy(): Promise<Policy | undefined> {
    if (!policyId) return undefined
    if (canManageReadConfirmation && workspaceId) {
      void refreshReadConfirmationsReport(queryClient, workspaceId, policyId)
    }
    const result = await refetchPolicies()
    if (result.isError) {
      toast.error(t('policyDetail.page.couldNotLoadLatest'), { description: getMessage(result.error, t('policyDetail.common.pleaseTryAgain')) })
      return undefined
    }
    return result.data?.find((candidate) => candidate.id === policyId)
  }

  async function toggle(status: PolicyToggleStatus) {
    if (!policy) return
    try { const updated = await setStatus(policy.id, status); const message = status === 'active' ? t('policyDetail.page.turnedOn') : t('policyDetail.page.turnedOff'); toast.success(message, { description: updated.name }); setAnnouncement(message) }
    catch (cause) { toast.error(t('policyDetail.page.couldNotUpdateStatus'), { description: getMessage(cause, t('policyDetail.common.pleaseTryAgain')) }) }
  }

  async function toggleReadConfirmation(required: boolean) {
    if (!policy) return
    try {
      await setReadConfirmation(policy.id, required)
      setAnnouncement(required ? t('policyDetail.page.askingRead') : t('policyDetail.page.stoppedAskingRead'))
    } catch (cause) {
      toast.error(cause instanceof ApiError && cause.message ? cause.message : t('read.saveError'))
    }
  }

  async function publishCurrent() {
    if (!policy) return
    try {
      const updated = await publish(policy.id)
      toast.success(t('policyDetail.page.published'), { description: updated.name })
      // The Publish button is gone now, so keep keyboard focus on the card.
      document.getElementById('policy-status')?.focus(); setAnnouncement(t('policyDetail.page.published'))
    } catch (cause) { toast.error(t('policyDetail.page.couldNotPublish'), { description: getMessage(cause, t('policyDetail.common.pleaseTryAgain')) }) }
  }

  function openDecision(next: Decision) {
    decidedRef.current = false
    setDecision(next)
    setShownDecision(next)
    setDecisionVersion(policy?.version ?? null)
    setDecisionConflict('')
    setNote('')
    setNoteError('')
  }

  async function confirmDecision() {
    if (!policy || !decision) return
    if (decision === 'reject' && !note.trim()) { setNoteError(t('policyDetail.page.explainReject')); return }
    const expectedVersion = decisionVersion ?? policy.version
    setDecisionConflict('')
    try {
      const updated = decision === 'submit'
        ? await submit(policy.id, note, expectedVersion)
        : decision === 'approve'
          ? await approve(policy.id, note, expectedVersion)
          : await reject(policy.id, note, expectedVersion)
      const message = decision === 'submit' ? t('policyDetail.page.submittedForApproval') : decision === 'approve' ? t('policyDetail.page.approved') : t('policyDetail.page.rejected')
      toast.success(message, { description: updated.name })
      decidedRef.current = true
      setAnnouncement(message)
      setDecision(null)
      // The dialog's own focus return can land on whatever control appears next; the status bar is the stable place.
      window.setTimeout(() => document.getElementById('policy-status')?.focus(), 300)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === HttpStatus.Conflict) {
        setDecisionConflict(cause.message)
      }
      toast.error(decision === 'submit' ? t('policyDetail.page.couldNotSubmit') : t('policyDetail.page.couldNotSaveDecision'), { description: getMessage(cause, t('policyDetail.common.pleaseTryAgain')) })
    }
  }

  async function deleteCurrent() {
    if (!policy) return
    try { await remove(policy.id); toast.success(t('policyDetail.page.removed'), { description: formatPolicyDisplayName(policy.name) }); navigate('/policies') }
    catch (cause) { toast.error(t('policyDetail.page.couldNotRemove'), { description: getMessage(cause, t('policyDetail.common.pleaseTryAgain')) }) }
    finally { setConfirmDelete(false) }
  }

  const loading = isLoading
  const showLoading = useLoadingIndicator(loading)
  if (loading || showLoading) return <PolicyDetailSkeleton visible={showLoading} />
  // A failed refresh keeps the loaded policy, and any dialog open over it.
  if (error && !policy) {
    return (
      <StateView
        kind="error"
        size="page"
        headingLevel={1}
        title={t('policyDetail.page.loadErrorTitle')}
        description={error || t('policyDetail.page.loadErrorDescription')}
        action={{ label: t('policyDetail.common.tryAgain'), onClick: () => void refetchPolicies() }}
        secondaryAction={{ label: t('policyDetail.common.backToPolicies'), onClick: () => navigate('/policies') }}
      />
    )
  }
  if (!policy) {
    return (
      <StateView
        kind="not-found"
        size="page"
        headingLevel={1}
        title={t('policyDetail.page.notFoundTitle')}
        description={t('policyDetail.page.notFoundDescription')}
        action={{ label: t('policyDetail.common.backToPolicies'), onClick: () => navigate('/policies') }}
      />
    )
  }

  const view = getPolicyStatusView(policy, history.events, access, reviewEnabled, reviewStatus === 'ready' ? 'ready' : reviewStatus === 'loading' ? 'loading' : 'error', new Date(), i18n.language)
  const searchQuery = searchParams.get('q')?.trim().toLowerCase() ?? ''
  const initialExpanded = Boolean(searchQuery && policy.description.toLowerCase().includes(searchQuery))
  const copy = shownDecision ? decisionCopy[shownDecision] : null
  return <><PolicyDetail policy={policy} policies={policies} members={members} view={view} events={history.events} historyLoading={history.isLoading} historyError={history.error} currentUserId={user?.id ?? ''} initialExpanded={initialExpanded} canEdit={canEdit} canDelete={canDelete} canManageReadConfirmation={canManageReadConfirmation} readReport={readConfirmations.report} readReportLoading={readConfirmations.isLoading} readReportError={readConfirmations.isError} isReadSettingUpdating={isReadSettingUpdating && readSettingPolicyId === policy.id} onSetReadConfirmation={canManageReadConfirmation ? (required) => void toggleReadConfirmation(required) : undefined} onOpenReaders={canManageReadConfirmation ? () => setReadersOpen(true) : undefined} offline={offline} isStatusUpdating={isStatusUpdating && statusUpdatingPolicyId === policy.id} isBusy={isWorkflowUpdating} announcement={announcement} onEdit={() => setEditorOpen(true)} onDuplicate={canCreate ? () => setDuplicating(policy) : undefined} onDelete={() => { if (canDelete) setConfirmDelete(true) }} onToggle={(checked) => void toggle(checked ? 'active' : 'inactive')} onPublish={() => void publishCurrent()} onSubmit={() => openDecision('submit')} onApprove={() => openDecision('approve')} onReject={() => openDecision('reject')} onRetrySettings={() => void refetchSettings()} onRetryHistory={() => void history.refetch()} onConfirmRead={confirmRead} onRefreshPolicies={refreshPolicies} />{canManageReadConfirmation ? <PolicyReadersSheet open={readersOpen} onOpenChange={setReadersOpen} policy={policy} report={readConfirmations.report} isLoading={readConfirmations.isLoading} isError={readConfirmations.isError} offline={offline} isReminding={readConfirmations.isReminding} remindedToday={readConfirmations.remindedToday} onRetry={() => void readConfirmations.refetch()} onRemind={readConfirmations.remind} /> : null}{duplicating && canCreate
      ? <PolicyDuplicateDialog policy={duplicating} onClose={() => setDuplicating(null)} />
      : <PolicyEditorDialog open={editorOpen} policy={policy} onOpenChange={setEditorOpen} onSave={save} onReloadLatest={reloadLatestPolicy} />}
    <Dialog open={decision !== null && reviewEnabled === true} onOpenChange={(open) => { if (!open) { setDecision(null); setDecisionConflict('') } }}><DialogContent className="approval-dialog" finalFocus={() => decidedRef.current ? document.getElementById('policy-status') : true}>{copy && <form onSubmit={(event) => { event.preventDefault(); void confirmDecision() }} noValidate>
      <DialogHeader><DialogTitle>{copy.title}</DialogTitle><DialogDescription>“{formatPolicyDisplayName(policy.name)}” · {copy.description}</DialogDescription></DialogHeader>
      {decisionConflict && <div className="policy-approval-notice items-center mb-4" role="alert"><TriangleAlert aria-hidden="true" /><span className="min-w-0 flex-1">{decisionConflict} {t('policyDetail.page.conflictNotice')}</span></div>}
      <Field data-invalid={Boolean(noteError)} className="approval-note-field"><FieldLabel htmlFor="approval-note">{copy.label} {shownDecision !== 'reject' && <span className="optional-label">{t('policyDetail.page.optional')}</span>}</FieldLabel><Textarea id="approval-note" value={note} onChange={(event) => { setNote(event.target.value); if (noteError) setNoteError('') }} aria-invalid={Boolean(noteError)} placeholder={copy.placeholder} rows={4} maxLength={1000} />{noteError ? <FieldError>{noteError}</FieldError> : <FieldDescription>{t('policyDetail.page.savedInHistory')}</FieldDescription>}</Field>
      <DialogFooter className="approval-dialog-footer"><Button type="button" variant="outline" onClick={() => { setDecision(null); setDecisionConflict('') }}>{decisionConflict ? t('policyDetail.page.reviewLatest') : tCommon('actions.cancel')}</Button><Button type="submit" disabled={isWorkflowUpdating || Boolean(decisionConflict)} className={shownDecision === 'reject' ? 'confirm-delete' : 'dialog-submit'}><ButtonSpinner active={isWorkflowUpdating} />{isWorkflowUpdating ? t('policyDetail.common.saving') : copy.confirm}</Button></DialogFooter>
    </form>}</DialogContent></Dialog>
    <AlertDialog open={canDelete && confirmDelete} onOpenChange={setConfirmDelete}><AlertDialogContent className="delete-dialog"><AlertDialogHeader><AlertDialogTitle>{t('policyDetail.common.removePolicyTitle')}</AlertDialogTitle><AlertDialogDescription>{t('policyDetail.common.removePolicyBody', { name: policy.name })}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{t('policyDetail.common.keepPolicy')}</AlertDialogCancel><AlertDialogAction className="confirm-delete" onClick={() => void deleteCurrent()}>{t('policyDetail.common.removePolicy')}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>
}

function useOffline() {
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine)
  useEffect(() => {
    const down = () => setOffline(true), up = () => setOffline(false)
    window.addEventListener('offline', down); window.addEventListener('online', up)
    return () => { window.removeEventListener('offline', down); window.removeEventListener('online', up) }
  }, [])
  return offline
}

function getMessage(error: unknown, fallback: string) { return error instanceof Error ? error.message : fallback }
