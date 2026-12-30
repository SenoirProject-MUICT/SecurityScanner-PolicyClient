import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { StateView } from '@/components/state-view/state-view'
import { useOpenSettings } from '@/components/shell/open-settings'
import { useMfaStatus } from '@/libs/two-step/hooks'
import { displayWorkspaceName } from '@/libs/workspaces'
import './two-step.css'

/**
 * Blocks workspace content with a calm, plain StateView when the workspace requires
 * two-step sign-in and the signed-in member has not enrolled yet.
 */
export function WorkspaceMfaGate({
  workspaceId,
  workspaceName,
  children,
}: {
  workspaceId: string
  workspaceName?: string | null
  children: ReactNode
}) {
  const { t } = useTranslation('settings')
  const openSettings = useOpenSettings()
  const navigate = useNavigate()
  const status = useMfaStatus(Boolean(workspaceId))

  const isBlocked = Boolean(
    workspaceId
      && status.data
      && !status.data.enrolled
      && status.data.blockedWorkspaceIds.includes(workspaceId),
  )

  if (!isBlocked) return <>{children}</>

  const name = workspaceName ? displayWorkspaceName(workspaceName) : t('twoStep.gate.fallbackWorkspace')

  return (
    <div className="mfa-gate">
      <StateView
        kind="no-access"
        size="section"
        title={t('twoStep.gate.title', { name })}
        description={t('twoStep.gate.description', { name })}
        action={{ label: t('twoStep.setupButton'), onClick: () => openSettings('security') }}
        secondaryAction={{ label: t('twoStep.gate.chooseOther'), onClick: () => navigate('/', { replace: true }) }}
      />
    </div>
  )
}
