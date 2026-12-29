import { useTranslation } from 'react-i18next'
import { Link2, Mail } from 'lucide-react'
import { FeatureStatusRow } from '@/components/settings/feature-status-row'

type InviteEmailMode = 'off' | 'https_required' | 'failing'

export function InviteDialogStatusRows({
  mode,
  isPlatformOwner,
  failureTip,
  onOpenEmailSettings,
}: {
  mode: InviteEmailMode
  isPlatformOwner: boolean
  failureTip?: string
  onOpenEmailSettings?: () => void
}) {
  const { t } = useTranslation()
  const status = mode === 'failing' ? 'cant-send' : 'cant-use'
  const tip = mode === 'failing'
    ? (failureTip ?? t('workspaces.invite.failureFallback'))
    : mode === 'https_required'
      ? (isPlatformOwner
          ? t('workspaces.invite.tipHttpsOwner')
          : t('workspaces.invite.tipHttpsOther'))
      : (isPlatformOwner
          ? t('workspaces.invite.tipOffOwner')
          : t('workspaces.invite.tipOffOther'))

  const actionLabel = mode === 'https_required'
    ? t('workspaces.invite.seeEncryption')
    : t('workspaces.invite.connectEmail')

  return (
    <div className="invite-status-block">
      <ul className="fsr-list">
        <FeatureStatusRow
          icon={<Mail strokeWidth={1.75} />}
          name={t('workspaces.invite.invitationEmails')}
          status={status}
          statusLabel={t(status === 'cant-send' ? 'workspaces.invite.statusCantSend' : 'workspaces.invite.statusCantUse')}
          tip={tip}
        />
        <FeatureStatusRow
          icon={<Link2 strokeWidth={1.75} />}
          name={t('workspaces.invite.inviteLink')}
          status="on"
          statusLabel={t('workspaces.invite.statusOn')}
        />
      </ul>
      {mode !== 'failing' && isPlatformOwner && onOpenEmailSettings && (
        <button
          type="button"
          className="invite-inline-link"
          onClick={onOpenEmailSettings}
        >
          {actionLabel}
        </button>
      )}
    </div>
  )
}

export function InviteListEmailNotice({
  mode,
  isPlatformOwner,
  onOpenEmailSettings,
}: {
  mode: 'off' | 'https_required'
  isPlatformOwner: boolean
  onOpenEmailSettings?: () => void
}) {
  const { t } = useTranslation()
  const tip = mode === 'https_required'
    ? (isPlatformOwner
        ? t('workspaces.invite.tipHttpsOwner')
        : t('workspaces.invite.tipHttpsOther'))
    : (isPlatformOwner
        ? t('workspaces.invite.tipOffOwner')
        : t('workspaces.invite.tipOffOther'))

  const actionLabel = mode === 'https_required'
    ? t('workspaces.invite.seeEncryption')
    : t('workspaces.invite.connectEmail')

  return (
    <div className="invite-list-notice">
      <ul className="fsr-list">
        <FeatureStatusRow
          icon={<Mail strokeWidth={1.75} />}
          name={t('workspaces.invite.invitationEmails')}
          status="cant-use"
          statusLabel={t('workspaces.invite.statusCantUse')}
          tip={tip}
          tipSide="bottom"
        />
      </ul>
      {isPlatformOwner && onOpenEmailSettings && (
        <button
          type="button"
          className="invite-inline-link"
          onClick={onOpenEmailSettings}
        >
          {actionLabel}
        </button>
      )}
    </div>
  )
}
