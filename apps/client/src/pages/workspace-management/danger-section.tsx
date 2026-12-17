import { useState, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaces, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import type { WorkspaceOption } from '@/libs/workspaces'
import { TransferOwnershipDialog } from './transfer-ownership-dialog'
import { displayWorkspaceName } from '@/libs/workspaces'

/** Transfer ownership and delete: one bordered group, two rows. Behaviour is unchanged. */
export function DangerSection({ workspace }: { workspace: WorkspaceOption }) {
  const navigate = useNavigate()
  const { selectedWorkspaceId, deleteWorkspace, isMutating } = useWorkspaces()
  const { members, transferOwnership, isMutating: isMemberMutating } = useWorkspaceMembers()
  // Ownership can only move to an active Security admin; without one there is nothing to hand over.
  const securityAdmins = members.filter((member) => member.role === 'security_admin' && member.status === 'active')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleteNameConfirmation, setDeleteNameConfirmation] = useState('')
  const [transferOpen, setTransferOpen] = useState(false)

  async function confirmDelete(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault()
    if (deleteNameConfirmation !== workspace.name) return
    setDeleteError('')
    try {
      await deleteWorkspace(workspace.id)
      setDeleteOpen(false)
      toast.success('Workspace deleted', { description: `${displayWorkspaceName(workspace.name)} and its data were removed.` })
      navigate('/', { replace: true })
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : 'Could not delete the workspace. Try again.')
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
          <strong>Transfer ownership</strong>
          <p>Hand {displayWorkspaceName(workspace.name)} to one of its active Security admins. They become the Owner; you become a Security admin.</p>
          {securityAdmins.length === 0 && <p>There is no active Security admin to receive it. Promote someone in Members first.</p>}
        </div>
        <Button type="button" variant="outline" className="workspace-danger-button" disabled={securityAdmins.length === 0} onClick={() => setTransferOpen(true)}>Transfer ownership</Button>
      </div>
      <div className="ws-danger-row">
        <div><strong>Delete this workspace</strong><p>Permanently deletes {workspace.name}, its policies, labels, join codes and member access.</p></div>
        <Button type="button" variant="outline" className="workspace-danger-button" onClick={() => { setDeleteError(''); setDeleteNameConfirmation(''); setDeleteOpen(true) }}>Delete workspace</Button>
      </div>
    </div>

    <AlertDialog open={deleteOpen} onOpenChange={(open) => { if (!isMutating) { setDeleteOpen(open); if (!open) { setDeleteError(''); setDeleteNameConfirmation('') } } }}>
      <AlertDialogContent className="workspace-delete-dialog">
        <AlertDialogHeader><AlertDialogTitle>Delete workspace</AlertDialogTitle><AlertDialogDescription>This permanently deletes <strong>{workspace.name}</strong> and all of its policies, labels, join codes, and member access. This action cannot be undone.</AlertDialogDescription></AlertDialogHeader>
        <Field>
          <FieldLabel htmlFor="confirm-workspace-name">Type the workspace name to confirm</FieldLabel>
          <Input id="confirm-workspace-name" autoComplete="off" value={deleteNameConfirmation} onChange={(event) => setDeleteNameConfirmation(event.target.value)} placeholder={workspace.name} />
        </Field>
        {deleteError && <Alert variant="destructive"><AlertDescription>{deleteError}</AlertDescription></Alert>}
        <AlertDialogFooter><AlertDialogCancel disabled={isMutating}>Cancel</AlertDialogCancel><AlertDialogAction className="workspace-danger-confirm" disabled={isMutating || deleteNameConfirmation !== workspace.name} onClick={(event) => void confirmDelete(event)}>{isMutating ? 'Deleting…' : 'Delete workspace'}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <TransferOwnershipDialog open={transferOpen} onOpenChange={setTransferOpen} workspaceName={workspace.name} members={members} busy={isMemberMutating} transfer={transfer} />
  </>
}
