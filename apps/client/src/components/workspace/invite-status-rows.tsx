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
  const status = mode === 'failing' ? 'cant-send' : 'cant-use'
  const tip = mode === 'failing'
    ? (failureTip ?? 'The email service didn’t take this email. Your platform owner can check why.')
    : mode === 'https_required'
      ? (isPlatformOwner
          ? 'Email needs HTTPS. Make an invite link and send it yourself.'
          : 'Email needs HTTPS. Ask your platform owner to set up HTTPS.')
      : (isPlatformOwner
          ? 'Email isn’t connected. Make an invite link and send it yourself.'
          : 'Email isn’t connected. Ask your platform owner to connect it.')

  const actionLabel = mode === 'https_required'
    ? 'See how to set up HTTPS'
    : 'Connect email'

  return (
    <div className="invite-status-block">
      <ul className="fsr-list">
        <FeatureStatusRow
          icon={<Mail strokeWidth={1.75} />}
          name="Invitation emails"
          status={status}
          tip={tip}
        />
        <FeatureStatusRow
          icon={<Link2 strokeWidth={1.75} />}
          name="Invite link"
          status="on"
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
  const tip = mode === 'https_required'
    ? (isPlatformOwner
        ? 'Email needs HTTPS. Copy a link and send it yourself.'
        : 'Email needs HTTPS. Ask your platform owner to set up HTTPS.')
    : (isPlatformOwner
        ? 'Email isn’t connected. Copy a link and send it yourself.'
        : 'Email isn’t connected. Ask your platform owner to connect it.')

  const actionLabel = mode === 'https_required'
    ? 'See how to set up HTTPS'
    : 'Connect email'

  return (
    <div className="invite-list-notice">
      <ul className="fsr-list">
        <FeatureStatusRow
          icon={<Mail strokeWidth={1.75} />}
          name="Invitation emails"
          status="cant-use"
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
