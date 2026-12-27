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
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { useOffline } from '@/libs/hooks/use-offline'
import { usePolicies } from '@/libs/policies/hooks'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { formatFullDateKey } from '@/libs/policies/library'
import { toDateKey, type Policy, type PolicyDraftInput, type PolicyToggleStatus } from '@/libs/policies'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'

export function PoliciesPage() {
  const queryClient = useQueryClient()
  const { policies, isLoading, error, refetch, create, update, remove, setStatus, pendingStatusById, refetchPolicies } = usePolicies()
  const navigate = useWorkspaceNavigate()
  const { role } = useWorkspaceRole()
  const offline = useOffline()
  const canEdit = canWritePolicies(role)
  const canDelete = canDeletePolicies(role)
  const canCreate = canCreatePolicy(role)
  const canReview = canChangePolicyStatus(role)
  const canToggle = canChangePolicyStatus(role)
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

  async function toggleStatus(policy: Policy, target: PolicyToggleStatus, options?: { isUndo?: boolean }) {
    if (!canToggle) return
    const displayName = formatPolicyDisplayName(policy.name)
    // Check the latest server state first so we don't overwrite another admin's switch or offer Undo for it.
    const latest = await refetchPolicies()
    if (latest.isError) {
      toast.error(target === 'active' ? 'Still off. Couldn’t save the change.' : 'Still on. Couldn’t save the change.', {
        description: displayName,
        action: { label: 'Try again', onClick: () => void toggleStatus(policy, target, options) },
      })
      return
    }
    const fresh = latest.data?.find((item) => item.id === policy.id)
    if (!fresh) {
      toast.error('This policy was deleted.', { description: displayName })
      return
    }
    if (fresh.status === target) return

    try {
      const updated = await setStatus(fresh.id, target)
      const turningOn = target === 'active'
      if (options?.isUndo) {
        toast.success(turningOn ? 'Policy turned on' : 'Policy turned off', { description: displayName })
        return
      }
      const startsLater = turningOn && updated.effectiveFrom && updated.effectiveFrom > toDateKey(new Date())
      const title = startsLater
        ? `Policy turned on. It starts on ${formatFullDateKey(updated.effectiveFrom!)}.`
        : turningOn
          ? 'Policy turned on'
          : 'Policy turned off'
      const undoTarget: PolicyToggleStatus = turningOn ? 'inactive' : 'active'
      toast.success(title, {
        description: displayName,
        duration: 10_000,
        action: {
          label: 'Undo',
          onClick: () => void toggleStatus(updated, undoTarget, { isUndo: true }),
        },
      })
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : undefined
      if (status === 409) {
        toast.error(target === 'active' ? 'Not turned on. It needs approval first.' : 'Not turned off. It needs approval first.', {
          description: displayName,
          action: { label: 'Open', onClick: () => navigate(`/policies/${policy.id}`) },
        })
        return
      }
      if (status === 403) {
        toast.error('You can’t change policies any more. Ask the workspace owner.', { description: displayName })
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all() })
        return
      }
      if (status === 404) {
        toast.error('This policy was deleted.', { description: displayName })
        return
      }
      toast.error(target === 'active' ? 'Still off. Couldn’t save the change.' : 'Still on. Couldn’t save the change.', {
        description: displayName,
        action: { label: 'Try again', onClick: () => void toggleStatus(policy, target, options) },
      })
    }
  }

  return <>
    <PoliciesSection policies={policies} isLoading={isLoading} loadError={error} onRetry={() => void refetch()} onOpenPolicy={(policy) => navigate(`/policies/${policy.id}`)} onCreate={openBlankEditor} onOpenStarters={canCreate ? () => setStarterPickerOpen(true) : undefined} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} canToggle={canToggle} canReview={canReview} offline={offline} pendingStatusById={pendingStatusById} onEdit={setEditing} onDelete={requestDelete} onToggleStatus={(policy, next) => void toggleStatus(policy, next)} />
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
