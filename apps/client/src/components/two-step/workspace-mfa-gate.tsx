import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { Skeleton } from '@/components/ui/skeleton'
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
  requireMfa = false,
  children,
}: {
  workspaceId: string
  workspaceName?: string | null
  requireMfa?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('settings')
  const openSettings = useOpenSettings()
  const navigate = useNavigate()
  const status = useMfaStatus(Boolean(workspaceId))

  const name = workspaceName ? displayWorkspaceName(workspaceName) : t('twoStep.gate.fallbackWorkspace')

  // For workspaces known to require MFA, do not mount protected outlet content until enrollment is confirmed.
  if (workspaceId && requireMfa && status.isPending) {
    return (
      <div className="mfa-gate" aria-busy="true" aria-label={t('twoStep.loading')}>
        <div className="mfa-skeleton">
          <Skeleton style={{ height: 24, width: '60%' }} />
          <Skeleton style={{ height: 14, width: '80%' }} />
          <Skeleton style={{ height: 36, width: 120 }} />
        </div>
      </div>
    )
  }

  if (workspaceId && requireMfa && (status.isError || !status.data)) {
    return (
      <div className="mfa-gate">
        <StateView
          kind="error"
          size="section"
          title={t('twoStep.unavailable.title')}
          description={t('twoStep.unavailable.description')}
          action={{ label: t('twoStep.tryAgain'), onClick: () => void status.refetch() }}
          secondaryAction={{ label: t('twoStep.gate.chooseOther'), onClick: () => navigate('/', { replace: true }) }}
        />
      </div>
    )
  }

  const isBlocked = Boolean(
    workspaceId
      && status.data
      && !status.data.enrolled
      && (requireMfa || status.data.blockedWorkspaceIds.includes(workspaceId)),
  )

  if (!isBlocked) return <>{children}</>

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
