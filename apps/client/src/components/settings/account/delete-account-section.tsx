import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Clock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { SettingsSection } from '@/components/settings/settings-section'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'
import { accountDeletionQueryKeys, useAccountDeletionPreview } from '@/libs/account-deletion/hooks'
import { classifyAccountDeletionError } from '@/libs/account-deletion/errors'
import { saveAccountDeletionReceipt } from '@/libs/account-deletion/receipt'
import type { AccountDeletionBlocker, AccountDeletionConfirmation, AccountDeletionPreview } from '@/libs/account-deletion/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useSettingsParam } from '@/components/settings-overlay/use-settings-param'
import { ConfirmIdentityDialog, FinalDeleteDialog } from './delete-account-dialogs'
import './account-safety.css'

/** The Account section's danger row; opening it swaps the section for the full impact summary. */
export function DeleteAccountSection({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation('settings')
  return <SettingsSection id="account-danger" headingLevel="h3" title={t('deleteAccount.sectionTitle')} description={t('deleteAccount.sectionDescription')}>
    <div className="account-danger-row">
      <div>
        <strong>{t('deleteAccount.rowTitle')}</strong>
        <p>{t('deleteAccount.rowDescription')}</p>
      </div>
      <Button type="button" variant="outline" className="workspace-danger-button" onClick={onOpen}>{t('deleteAccount.button')}</Button>
    </div>
  </SettingsSection>
}

export function DeleteAccountFlow({ user, onClose }: { user: AuthUser; onClose: () => void }) {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { signOut } = useAuthMutations()
  const { showSection } = useSettingsParam()
  const enterWorkspace = useWorkspaceStore((state) => state.enterWorkspace)
  const previewQuery = useAccountDeletionPreview(user.id, true)
  const preview = previewQuery.data
  const [dialog, setDialog] = useState<'confirm' | 'final' | null>(null)
  const [confirmation, setConfirmation] = useState<AccountDeletionConfirmation | null>(null)
  const [confirmedRevision, setConfirmedRevision] = useState(0)
  const [confirmError, setConfirmError] = useState('')
  const [notice, setNotice] = useState('')

  function applyBlockers(blockers: AccountDeletionBlocker[], revision?: number) {
    if (!blockers.length) { handleChanged(); return }
    queryClient.setQueryData<AccountDeletionPreview>(accountDeletionQueryKeys.preview(user.id), (current) => ({
      canDelete: false,
      blockers,
      affectedKeyCount: current?.affectedKeyCount ?? 0,
      affectedWorkspaceCount: current?.affectedWorkspaceCount ?? 0,
      revision: revision ?? current?.revision ?? 1,
    }))
    setDialog(null)
    setNotice('')
  }

  function handleChanged() {
    setDialog(null)
    setNotice(t('deleteAccount.errors.changed'))
    void previewQuery.refetch()
  }

  function handleInProgress() {
    setDialog(null)
    setNotice(t('deleteAccount.errors.inProgress'))
  }

  function handleProofRequired() {
    // An expired confirmation also answers proof_required: restart password confirmation and let
    // the confirmation endpoint decide whether an authenticator code is really required.
    setDialog('confirm')
    setConfirmError(t('deleteAccount.errors.proofAgain'))
  }

  function handleConfirmed(result: AccountDeletionConfirmation, revision: number) {
    setConfirmation(result)
    setConfirmedRevision(revision)
    setConfirmError('')
    setNotice('')
    setDialog('final')
  }

  async function handleAccepted(accepted: { statusToken: string; expiresAt: string }) {
    saveAccountDeletionReceipt({ statusToken: accepted.statusToken, expiresAt: accepted.expiresAt })
    setDialog(null)
    // The server already ended every session; clear this browser and go to the signed-out status page.
    try { await signOut() } catch { /* the session is gone either way */ }
    navigate('/account-deleted', { replace: true })
  }

  function transferWorkspace(workspaceId: string) {
    enterWorkspace(workspaceId)
    navigate(withWorkspaceId('/workspace-management?section=danger', workspaceId))
  }

  const platformBlocked = preview?.blockers.some((blocker) => blocker.kind === 'platform_owner') ?? false
  const workspaceBlockers = preview?.blockers.filter((blocker): blocker is Extract<AccountDeletionBlocker, { kind: 'workspace_owner' }> => blocker.kind === 'workspace_owner') ?? []

  return <div className="delete-account-flow">
    <button type="button" className="delete-account-back" onClick={onClose}><ChevronLeft aria-hidden="true" />{t('deleteAccount.back')}</button>

    {previewQuery.isPending && <div role="status" aria-label={t('deleteAccount.loading')} className="delete-account-flow-body">
      <Skeleton className="delete-account-skeleton-title" />
      <Skeleton className="delete-account-skeleton-line" />
      <Skeleton className="delete-account-skeleton-line is-short" />
    </div>}

    {previewQuery.isError && !preview && <StateView kind="error" size="section" headingLevel={3}
      title={t('deleteAccount.loadErrorTitle')}
      description={classifyAccountDeletionError(previewQuery.error).kind === 'in_progress' ? t('deleteAccount.errors.inProgress') : t('deleteAccount.loadErrorBody')}
      action={{ label: t('deleteAccount.tryAgain'), onClick: () => void previewQuery.refetch() }}
      secondaryAction={{ label: t('deleteAccount.backToAccount'), onClick: onClose }} />}

    {preview && previewQuery.isError && <p className="delete-account-error" role="alert">{t('deleteAccount.loadErrorBody')}</p>}

    {preview && !preview.canDelete && <div className="delete-account-flow-body">
      <h2 className="delete-account-heading">{t('deleteAccount.title')}</h2>

      {platformBlocked && <section className="delete-account-block" aria-label={t('deleteAccount.blocked.transferRequired')}>
        <span className="safety-status is-wait" role="status"><Clock aria-hidden="true" />{t('deleteAccount.blocked.transferRequired')}</span>
        <p className="delete-account-lede">{t('deleteAccount.blocked.platformBody')}</p>
        <Button type="button" onClick={() => showSection('admin-owner')}>{t('deleteAccount.blocked.transferPlatform')}</Button>
      </section>}

      {workspaceBlockers.length > 0 && <section className="delete-account-block" aria-label={t('deleteAccount.blocked.deletionBlocked')}>
        <span className="safety-status is-wait" role="status"><Clock aria-hidden="true" />{t('deleteAccount.blocked.deletionBlocked')}</span>
        <p className="delete-account-lede">{t('deleteAccount.blocked.workspaceBody')}</p>
        <div className="delete-account-impact">
          {workspaceBlockers.map((blocker) => <div className="delete-account-impact-row delete-account-blocker-row" key={blocker.workspaceId}>
            <div>
              <strong>{blocker.name ?? t('deleteAccount.blocked.workspaceFallback')}</strong>
              <p>{blocker.state === 'active' ? t('deleteAccount.blocked.stateActive')
                : blocker.state === 'deleted' ? t('deleteAccount.blocked.stateDeleted')
                  : blocker.state === 'purging' ? t('deleteAccount.blocked.statePurging')
                    : t('deleteAccount.blocked.stateUnknown')}</p>
            </div>
            <div className="delete-account-blocker-action">
              {blocker.state === 'active' && <Button type="button" variant="outline" onClick={() => transferWorkspace(blocker.workspaceId)}>{t('deleteAccount.blocked.transferWorkspace')}</Button>}
              {blocker.state === 'deleted' && <Button type="button" variant="outline" onClick={() => showSection('deleted-workspaces')}>{t('deleteAccount.blocked.openDeleted')}</Button>}
              {blocker.state === 'purging' && <span className="safety-status is-wait"><Clock aria-hidden="true" />{t('deleteAccount.blocked.removing')}</span>}
            </div>
          </div>)}
        </div>
      </section>}

      {!platformBlocked && workspaceBlockers.length === 0 && <p className="delete-account-error" role="alert">{t('deleteAccount.errors.changed')}</p>}
      {notice && <p className="delete-account-error" role="alert">{notice}</p>}

      <div className="delete-account-actions">
        <Button type="button" variant="outline" onClick={() => { setNotice(''); void previewQuery.refetch() }}>{t('deleteAccount.blocked.checkAgain')}</Button>
        <Button type="button" variant="outline" onClick={onClose}>{t('deleteAccount.backToAccount')}</Button>
      </div>
    </div>}

    {preview && preview.canDelete && <div className="delete-account-flow-body">
      <h2 className="delete-account-heading">{t('deleteAccount.title')}</h2>
      <p className="delete-account-lede">{t('deleteAccount.lede')}</p>
      {notice && <p className="delete-account-error" role="alert">{notice}</p>}
      <div className="delete-account-impact">
        <div className="delete-account-impact-row">
          <strong>{t('deleteAccount.impact.removedTitle')}</strong>
          <p>{preview.affectedWorkspaceCount === 1 ? t('deleteAccount.impact.removedOne') : t('deleteAccount.impact.removedMany', { count: preview.affectedWorkspaceCount })}</p>
        </div>
        <div className="delete-account-impact-row">
          <strong>{t('deleteAccount.impact.revokedTitle')}</strong>
          <p>{preview.affectedKeyCount === 0 ? t('deleteAccount.impact.revokedNone')
            : preview.affectedKeyCount === 1 ? t('deleteAccount.impact.revokedOne')
              : t('deleteAccount.impact.revokedMany', { count: preview.affectedKeyCount })}</p>
        </div>
        <div className="delete-account-impact-row">
          <strong>{t('deleteAccount.impact.keptTitle')}</strong>
          <p>{t('deleteAccount.impact.kept')}</p>
        </div>
        <div className="delete-account-impact-row">
          <strong>{t('deleteAccount.impact.auditTitle')}</strong>
          <p>{t('deleteAccount.impact.audit')}</p>
        </div>
      </div>
      <div className="delete-account-actions">
        <Button type="button" variant="outline" onClick={onClose}>{t('deleteAccount.cancel')}</Button>
        <Button type="button" onClick={() => { setNotice(''); setConfirmError(''); setDialog('confirm') }}>{t('deleteAccount.continue')}</Button>
      </div>
    </div>}

    {dialog === 'confirm' && preview && <ConfirmIdentityDialog
      name={user.name}
      email={user.email}
      revision={preview.revision}
      initialError={confirmError}
      onClose={() => { setDialog(null); setConfirmError('') }}
      onConfirmed={handleConfirmed}
      onBlockers={applyBlockers}
      onChanged={handleChanged}
      onInProgress={handleInProgress} />}

    {dialog === 'final' && confirmation && <FinalDeleteDialog
      confirmationToken={confirmation.confirmationToken}
      revision={confirmedRevision}
      onClose={() => setDialog(null)}
      onAccepted={(accepted) => void handleAccepted(accepted)}
      onBlockers={applyBlockers}
      onChanged={handleChanged}
      onProofRequired={handleProofRequired} />}
  </div>
}
