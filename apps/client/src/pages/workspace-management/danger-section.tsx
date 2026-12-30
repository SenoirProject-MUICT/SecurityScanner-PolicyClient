import { useId, useState, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaces, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import type { WorkspaceOption } from '@/libs/workspaces'
import { useDeletedWorkspaceResultStore } from '@/stores/deleted-workspace-result-store'
import { useAuth } from '@/stores/auth-store'
import { TransferOwnershipDialog } from './transfer-ownership-dialog'
import { displayWorkspaceName } from '@/libs/workspaces'

/** Transfer ownership and delete: one bordered group, two rows. */
export function DangerSection({ workspace }: { workspace: WorkspaceOption }) {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const { user } = useAuth()
  const { selectedWorkspaceId, deleteWorkspace, isMutating } = useWorkspaces()
  const { members, canManage, isLoading, error: membersError, transferOwnership, isMutating: isMemberMutating } = useWorkspaceMembers()
  // Ownership can only move to an active Security admin; without one there is nothing to hand over.
  const hasSecurityAdmin = members.some((member) => member.role === 'security_admin' && member.status === 'active')
  const transferHintId = useId()
  const transferHint = isLoading ? t('workspace.danger.checkingReceiver')
    : membersError ? t('workspace.danger.checkFailed')
    : !hasSecurityAdmin ? t('workspace.danger.noSecurityAdmin')
    : undefined
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleteNameConfirmation, setDeleteNameConfirmation] = useState('')
  const [transferOpen, setTransferOpen] = useState(false)

  async function confirmDelete(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault()
    if (deleteNameConfirmation !== workspace.name) return
    setDeleteError('')
    try {
      const moved = await deleteWorkspace(workspace.id, workspace.name)
      setDeleteOpen(false)
      useDeletedWorkspaceResultStore.getState().setJustDeleted({ userId: user?.id ?? '', workspaceId: workspace.id, name: workspace.name, purgeAfter: moved.purgeAfter })
      navigate('/', { replace: true })
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : t('workspace.danger.deleteFailed'))
    }
  }

  // Transferring makes someone else the owner, so this page stops being reachable: leave it for the Overview
  // before the workspace list refreshes, so the route guard never has to announce that.
  async function transfer(memberId: string) {
    await transferOwnership(memberId)
    navigate(withWorkspaceId('/', workspace.id || selectedWorkspaceId), { replace: true })
  }

  return <>
    <div className="ws-danger-group">
      <div className="ws-danger-row">
        <div>
          <strong>{t('workspace.danger.transferTitle')}</strong>
          <p>{t('workspace.danger.transferDesc', { name: displayWorkspaceName(workspace.name) })}</p>
        </div>
        <div className="ws-danger-control">
          <Button
            type="button"
            variant="outline"
            className="workspace-danger-button"
            focusableWhenDisabled
            disabled={Boolean(transferHint)}
            aria-describedby={transferHint ? transferHintId : undefined}
            onClick={() => { if (!transferHint) setTransferOpen(true) }}
          >
            {t('workspace.danger.transferButton')}
          </Button>
          {transferHint && <p id={transferHintId}>{transferHint}</p>}
          {!isLoading && !membersError && !hasSecurityAdmin && canManage && <Link to={{ search: '?section=members' }} className="ws-danger-members">{t('workspace.danger.goToMembers')}</Link>}
        </div>
      </div>
      <div className="ws-danger-row">
        <div><strong>{t('workspace.danger.deleteTitle')}</strong><p>{t('workspace.danger.deleteDesc', { name: displayWorkspaceName(workspace.name) })}</p></div>
        <Button type="button" variant="outline" className="workspace-danger-button" onClick={() => { setDeleteError(''); setDeleteNameConfirmation(''); setDeleteOpen(true) }}>{t('workspace.danger.deleteButton')}</Button>
      </div>
    </div>
    <p className="ws-danger-links">
      <Link className="ws-danger-members" to={{ search: `?${new URLSearchParams({ section: 'danger', settings: 'deleted-workspaces' })}` }}>{t('workspace.danger.deletedWorkspacesLink')}</Link>
    </p>

    <AlertDialog open={deleteOpen} onOpenChange={(open) => { if (!isMutating) { setDeleteOpen(open); if (!open) { setDeleteError(''); setDeleteNameConfirmation('') } } }}>
      <AlertDialogContent className="workspace-delete-dialog">
        <AlertDialogHeader><AlertDialogTitle>{t('workspace.danger.dialogTitle', { name: displayWorkspaceName(workspace.name) })}</AlertDialogTitle><AlertDialogDescription>{t('workspace.danger.dialogDesc', { name: displayWorkspaceName(workspace.name) })}</AlertDialogDescription></AlertDialogHeader>
        <p className="workspace-delete-note">{t('workspace.danger.dialogDescServices')}</p>
        <Field>
          <FieldLabel htmlFor="confirm-workspace-name">{t('workspace.danger.confirmNameLabel', { name: displayWorkspaceName(workspace.name) })}</FieldLabel>
          <Input id="confirm-workspace-name" autoComplete="off" value={deleteNameConfirmation} onChange={(event) => setDeleteNameConfirmation(event.target.value)} placeholder={workspace.name} />
        </Field>
        {deleteError && <Alert variant="destructive"><AlertDescription>{deleteError}</AlertDescription></Alert>}
        <AlertDialogFooter><AlertDialogCancel disabled={isMutating}>{t('workspace.danger.cancel')}</AlertDialogCancel><AlertDialogAction className="workspace-danger-confirm" disabled={isMutating || deleteNameConfirmation !== workspace.name} onClick={(event) => void confirmDelete(event)}>{isMutating ? t('workspace.danger.deleting') : t('workspace.danger.deleteButton')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <TransferOwnershipDialog open={transferOpen} onOpenChange={setTransferOpen} workspaceName={workspace.name} members={members} busy={isMemberMutating} transfer={transfer} />
  </>
}
