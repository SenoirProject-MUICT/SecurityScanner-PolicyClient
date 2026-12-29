import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { PolicyAssistant } from '@/components/policy-assistant'
import { usePolicies } from '@/libs/policies/hooks'
import type { Policy, PolicyDraftInput } from '@/libs/policies'

export function AssistantPage() {
  const { t } = useTranslation('policies')
  const { create } = usePolicies()
  const navigate = useWorkspaceNavigate()
  async function save(input: PolicyDraftInput): Promise<Policy> {
    const created = await create(input)
    toast.success(t('assistant.page.savedToast'), { description: created.name })
    navigate(`/policies/${created.id}`)
    return created
  }
  return <PolicyAssistant onSave={save} />
}
