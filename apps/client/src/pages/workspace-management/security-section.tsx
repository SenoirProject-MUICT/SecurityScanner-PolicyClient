import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, MinusCircle } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useOpenSettings } from '@/components/shell/open-settings'
import { getApiErrorMeta } from '@/libs/auth/account-proofs'
import { displayWorkspaceName, type WorkspaceOption } from '@/libs/workspaces'
import { useMfaStatus, useSetWorkspaceMfa } from '@/libs/two-step/hooks'
import { SettingsPageHeader } from './settings-page-header'
import { sectionDescriptionText, sectionTitleText } from './sections'
import '@/components/two-step/two-step.css'

export function WorkspaceSecuritySection({ workspace }: { workspace: WorkspaceOption }) {
  const { t } = useTranslation('settings')
  const openSettings = useOpenSettings()
  const mfaStatus = useMfaStatus()
  const updateRequirement = useSetWorkspaceMfa(workspace.id)

  const [overrideRequired, setOverrideRequired] = useState<boolean | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<boolean | null>(null)
  const [error, setError] = useState('')

  const workspaceRequiredFromStatus = mfaStatus.data
    ? Boolean(
        mfaStatus.data.blockedWorkspaceIds.includes(workspace.id)
          || workspace.requireMfa,
      )
    : Boolean(workspace.requireMfa)

  const required = overrideRequired ?? workspaceRequiredFromStatus
  const ownerEnrolled = mfaStatus.data?.enrolled ?? false
  const isOwner = workspace.role === 'owner'
  const name = displayWorkspaceName(workspace.name)

  async function applyChange(nextRequired: boolean) {
    setError('')
    try {
      const result = await updateRequirement.mutateAsync(nextRequired)
      setOverrideRequired(result.requireMfa)
      setConfirmTarget(null)
      toast.success(
        nextRequired
          ? t('workspace.security.toastEnabled', { name })
          : t('workspace.security.toastDisabled', { name }),
      )
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      setConfirmTarget(null)
      if (meta.code === 'proof_required') {
        setError(t('workspace.security.errors.ownerMfaRequired'))
      } else if (meta.code === 'setup_closed') {
        setError(t('workspace.security.errors.setupClosed'))
      } else if (meta.status === 403) {
        setError(t('workspace.security.errors.ownerOnly'))
      } else {
        setError(meta.message || t('workspace.security.errors.saveFailed'))
      }
    }
  }

  return (
    <>
      <SettingsPageHeader
        title={sectionTitleText('security', t)}
        description={sectionDescriptionText('security', t)}
      />

      {mfaStatus.isPending ? (
        <div className="mfa-skeleton" aria-busy="true" aria-label={t('twoStep.loading')}>
          <Skeleton style={{ height: 22, width: '60%' }} />
          <Skeleton style={{ height: 14, width: '44%' }} />
        </div>
      ) : (
        <div className="mfa-rows">
          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('workspace.security.requireTitle')}</strong>
              <p>
                {t(required ? 'workspace.security.requireDescOn' : 'workspace.security.requireDescOff', { name })}
              </p>
              {!isOwner && <p>{t('workspace.security.ownerOnlyHint')}</p>}
              {isOwner && !ownerEnrolled && (
                <p>
                  {t('workspace.security.enrollFirstHint')}{' '}
                  <button type="button" className="mfa-link-btn" onClick={() => openSettings('security')}>
                    {t('workspace.security.openPersonalSecurity')}
                  </button>
                </p>
              )}
              {error && <p className="mfa-status is-danger" role="alert" style={{ marginTop: 8 }}>{error}</p>}
            </div>
            <div className="mfa-row-actions">
              <span className={`mfa-status${required ? '' : ' is-muted'}`}>
                {required ? <CheckCircle2 aria-hidden="true" /> : <MinusCircle aria-hidden="true" />}
                {required ? t('workspace.security.statusRequired') : t('workspace.security.statusOff')}
              </span>
              {isOwner && (
                <Button
                  type="button"
                  variant={required ? 'outline' : 'default'}
                  disabled={updateRequirement.isPending || (!ownerEnrolled && !required)}
                  onClick={() => {
                    setError('')
                    setConfirmTarget(!required)
                  }}
                >
                  {required ? t('workspace.security.stopButton') : t('workspace.security.requireButton')}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      <AlertDialog open={confirmTarget !== null} onOpenChange={(next) => { if (!next && !updateRequirement.isPending) setConfirmTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmTarget
                ? t('workspace.security.confirmOnTitle')
                : t('workspace.security.confirmOffTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmTarget
                ? t('workspace.security.confirmOnBody', { name })
                : t('workspace.security.confirmOffBody', { name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={updateRequirement.isPending}>{t('twoStep.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={updateRequirement.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (confirmTarget !== null) void applyChange(confirmTarget)
              }}
            >
              {updateRequirement.isPending
                ? t('twoStep.checking')
                : confirmTarget
                  ? t('workspace.security.confirmOnAction')
                  : t('workspace.security.confirmOffAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
