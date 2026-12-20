import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canChangePolicyStatus, canCreatePolicy, canDeletePolicies, canWritePolicies } from '@/libs/workspaces/permissions'
import { toast } from 'sonner'
import { PoliciesSection } from '@/components/policies-section'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { StarterPolicyPicker } from '@/components/starter-policy-picker'
import type { PolicyStarter } from '@/constants/policy-starters'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { usePolicies } from '@/libs/policies/hooks'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import type { Policy, PolicyDraftInput } from '@/libs/policies'

export function PoliciesPage() {
  const { policies, isLoading, error, refetch, create, update, remove, refetchPolicies } = usePolicies()
  const navigate = useWorkspaceNavigate()
  const { role } = useWorkspaceRole()
  const canEdit = canWritePolicies(role)
  const canDelete = canDeletePolicies(role)
  const canCreate = canCreatePolicy(role)
  const canReview = canChangePolicyStatus(role)
  const [openedHere, setEditorOpen] = useState(false)
  const [starterPickerOpen, setStarterPickerOpen] = useState(false)
  const [starter, setStarter] = useState<PolicyStarter | undefined>()
  const [editing, setEditing] = useState<Policy | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Policy | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()
  // The sidebar's "Create a policy" button arrives as ?new=1; a reviewer's URL never opens the editor.
  const requested = canCreate && searchParams.get('new') === '1'
  const editorOpen = openedHere || requested

  function changeEditorOpen(open: boolean) {
    setEditorOpen(open)
    if (!open) setStarter(undefined)
    if (open || !requested) return
    const next = new URLSearchParams(searchParams)
    next.delete('new')
    setSearchParams(next, { replace: true })
  }

  function openBlankEditor() {
    setStarter(undefined)
    setEditorOpen(true)
  }

  function selectStarter(nextStarter: PolicyStarter) {
    if (!canCreate) return
    setStarterPickerOpen(false)
    setStarter(nextStarter)
    setEditorOpen(true)
  }

  async function save(input: PolicyDraftInput, signal?: AbortSignal): Promise<Policy> {
    try {
      const created = await create(input)
      if (signal?.aborted) {
        // Cancel closed the dialog, but the server already applied the change. Say so instead of hiding it.
        toast.success(`${savedLabel(created)} before you cancelled`, {
          description: created.name,
          action: { label: 'Open policy', onClick: () => navigate(`/policies/${created.id}`) },
        })
        return created
      }
      setEditorOpen(false)
      setStarter(undefined)
      toast.success(savedLabel(created), { description: formatPolicyDisplayName(created.name) })
      // Replace the ?new=1 entry, so Back does not open the editor again.
      navigate(`/policies/${created.id}`, { replace: requested })
      return created
    } catch (cause) {
      if (!signal?.aborted) toast.error('Could not create policy', { description: getMessage(cause) })
      throw cause
    }
  }

  async function saveUpdate(input: PolicyDraftInput, signal?: AbortSignal, expectedVersion?: number): Promise<Policy> {
    if (!editing) throw new Error('Policy not found')
    try {
      const saved = await update(editing.id, input, expectedVersion ?? editing.version)
      if (signal?.aborted) {
        toast.success('Policy updated before you cancelled', { description: formatPolicyDisplayName(saved.name) })
        return saved
      }
      setEditing(null)
      toast.success('Policy updated', { description: formatPolicyDisplayName(saved.name) })
      return saved
    } catch (cause) {
      if (!signal?.aborted) toast.error('Could not update policy', { description: getMessage(cause) })
      throw cause
    }
  }

  async function reloadLatestEditingPolicy(): Promise<Policy | undefined> {
    if (!editing) return undefined
    const id = editing.id
    const result = await refetchPolicies()
    return result.data?.find((candidate) => candidate.id === id)
  }

  function requestDelete(policy: Policy) {
    if (!canDelete) return
    setDeleteError('')
    setDeleteTarget(policy)
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    setDeleteError('')
    try {
      await remove(deleteTarget.id)
      toast.success('Policy deleted', { description: formatPolicyDisplayName(deleteTarget.name) })
      setDeleteTarget(null)
    } catch (cause) {
      setDeleteError(getMessage(cause))
    } finally {
      setDeleting(false)
    }
  }

  return <>
    <PoliciesSection policies={policies} isLoading={isLoading} loadError={error} onRetry={() => void refetch()} onOpenPolicy={(policy) => navigate(`/policies/${policy.id}`)} onCreate={openBlankEditor} onOpenStarters={canCreate ? () => setStarterPickerOpen(true) : undefined} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} canReview={canReview} onEdit={setEditing} onDelete={requestDelete} />
    <StarterPolicyPicker open={canCreate && starterPickerOpen} onOpenChange={setStarterPickerOpen} onSelect={selectStarter} />
    {/* One editor at a time: each one registers a router blocker for unsaved changes. */}
    {editing
      ? <PolicyEditorDialog open policy={editing} onOpenChange={(open) => { if (!open) setEditing(null) }} onSave={saveUpdate} onReloadLatest={reloadLatestEditingPolicy} />
      : <PolicyEditorDialog open={editorOpen} policy={null} starter={starter} onOpenChange={changeEditorOpen} onSave={save} />}
    <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null) }}>
      <AlertDialogContent className="delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{deleteTarget?.name}”?</AlertDialogTitle>
          <AlertDialogDescription>This removes the policy from your library and from future checks. Its history stays in the activity log. This can’t be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        {deleteError && <p className="delete-dialog-error" role="alert">{deleteError}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          <AlertDialogAction className="confirm-delete" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? 'Deleting…' : 'Delete policy'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function getMessage(error: unknown) { return error instanceof Error ? error.message : 'Please try again.' }
function savedLabel(policy: Policy) { return policy.status === 'pending' ? 'Policy submitted for approval' : policy.status === 'active' ? 'Policy published' : 'Draft saved' }
