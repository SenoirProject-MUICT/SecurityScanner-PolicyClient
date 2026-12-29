import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { usePolicies } from '@/libs/policies/hooks'
import type { Policy, PolicyDraftInput } from '@/libs/policies'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'

/** The editor filled in from one policy. Nothing is saved until "Save as draft", which makes a new policy. */
export function PolicyDuplicateDialog({ policy, onClose }: { policy: Policy; onClose: () => void }) {
  const { t } = useTranslation('policies')
  const { create, refetchPolicies } = usePolicies()
  const navigate = useWorkspaceNavigate()
  const [source, setSource] = useState(policy)

  // The list may be a while old: copy the newest text of this policy.
  useEffect(() => {
    let current = true
    void refetchPolicies().then(({ data }) => {
      const newest = data?.find((candidate) => candidate.id === policy.id)
      if (current && newest) setSource(newest)
    })
    return () => { current = false }
  }, [policy.id, refetchPolicies])

  async function save(input: PolicyDraftInput, signal?: AbortSignal): Promise<Policy> {
    // A failure is shown inside the editor, next to the text that is still there.
    const created = await create(input)
    const description = formatPolicyDisplayName(created.name)
    if (signal?.aborted) {
      toast.success(t('duplicate.savedBeforeCancel'), { description, action: { label: t('policyDetail.page.openPolicy'), onClick: () => navigate(`/policies/${created.id}`) } })
      return created
    }
    onClose()
    toast.success(t('overview.page.outcome.draftSaved'), { description })
    navigate(`/policies/${created.id}`)
    return created
  }

  return <PolicyEditorDialog open policy={null} copyOf={source} onOpenChange={(open) => { if (!open) onClose() }} onSave={save} />
}
