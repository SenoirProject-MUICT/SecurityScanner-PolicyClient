import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { toast } from 'sonner'
import { PoliciesSection } from '@/components/policies-section'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { usePolicies } from '@/libs/policies/hooks'
import type { Policy, PolicyDraftInput } from '@/libs/policies'

export function PoliciesPage() {
  const { policies, isLoading, error, refetch, create } = usePolicies()
  const navigate = useWorkspaceNavigate()
  const [openedHere, setEditorOpen] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  // The sidebar's "Create a policy" button arrives as ?new=1.
  const requested = searchParams.get('new') === '1'
  const editorOpen = openedHere || requested

  function changeEditorOpen(open: boolean) {
    setEditorOpen(open)
    if (open || !requested) return
    const next = new URLSearchParams(searchParams)
    next.delete('new')
    setSearchParams(next, { replace: true })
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
      toast.success(savedLabel(created), { description: created.name })
      // Replace the ?new=1 entry, so Back does not open the editor again.
      navigate(`/policies/${created.id}`, { replace: requested })
      return created
    } catch (cause) {
      if (!signal?.aborted) toast.error('Could not create policy', { description: getMessage(cause) })
      throw cause
    }
  }

  return <><PoliciesSection policies={policies} isLoading={isLoading} loadError={error} onRetry={() => void refetch()} onOpenPolicy={(policy) => navigate(`/policies/${policy.id}`)} onCreate={() => setEditorOpen(true)} /><PolicyEditorDialog open={editorOpen} policy={null} onOpenChange={changeEditorOpen} onSave={save} /></>
}

function getMessage(error: unknown) { return error instanceof Error ? error.message : 'Please try again.' }
function savedLabel(policy: Policy) { return policy.status === 'pending' ? 'Policy submitted for approval' : policy.status === 'active' ? 'Policy published' : 'Draft saved' }
