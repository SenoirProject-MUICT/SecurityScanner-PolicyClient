import { useId, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Info,
  KeyRound,
  Link2,
  LockKeyhole,
  MailCheck,
  MinusCircle,
  Unplug,
  UserPlus,
} from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  emailStatusTips,
  type EmailTipAudience,
  type EmailUnavailableReason,
} from '@/libs/platform/email'
import './feature-status-row.css'

export type FeatureStatusKind =
  | 'on'
  | 'connected'
  | 'not-connected'
  | 'off'
  | 'cant-use'
  | 'cant-send'

const STATUS_META: Record<FeatureStatusKind, { label: string; tone: string }> = {
  on: { label: 'On', tone: 'is-on' },
  connected: { label: 'Connected', tone: 'is-on' },
  'not-connected': { label: 'Not connected', tone: 'is-neutral' },
  off: { label: 'Off', tone: 'is-off' },
  'cant-use': { label: 'Can’t use', tone: 'is-cant-use' },
  'cant-send': { label: 'Can’t send', tone: 'is-cant-send' },
}

function StatusIcon({ kind }: { kind: FeatureStatusKind }) {
  switch (kind) {
    case 'on':
    case 'connected':
      return <CheckCircle2 aria-hidden="true" strokeWidth={2} />
    case 'not-connected':
      return <Unplug aria-hidden="true" strokeWidth={1.75} />
    case 'off':
      return <MinusCircle aria-hidden="true" strokeWidth={1.75} />
    case 'cant-use':
      return <Ban aria-hidden="true" strokeWidth={1.9} />
    case 'cant-send':
      return <AlertTriangle aria-hidden="true" strokeWidth={1.9} />
  }
}

export function StatusBadgeWithTip({
  featureName,
  status,
  statusLabel,
  tip,
  tipSide = 'top',
}: {
  featureName: string
  status: FeatureStatusKind
  statusLabel?: string
  tip?: ReactNode
  tipSide?: 'top' | 'bottom'
}) {
  const [open, setOpen] = useState(false)
  const descriptionId = useId()
  const meta = STATUS_META[status]
  const label = statusLabel ?? meta.label
  const needsTip = Boolean(tip) && (status === 'cant-use' || status === 'cant-send')

  if (!needsTip) {
    return (
      <span className={`fsr-status ${meta.tone}`}>
        <StatusIcon kind={status} />
        <span>{label}</span>
      </span>
    )
  }

  return (
    <TooltipProvider delay={200}>
      <Tooltip
        open={open}
        onOpenChange={(next, details) => {
          // A tap on phones presses the trigger; keep it open instead of toggling closed immediately.
          if (!next && details?.reason === 'trigger-press') return
          setOpen(next)
        }}
      >
        <TooltipTrigger
          render={
            <button
              type="button"
              className={`fsr-status fsr-status-btn ${meta.tone}`}
              aria-label={`${featureName}: ${label}`}
              aria-describedby={descriptionId}
              onClick={() => setOpen(true)}
            />
          }
        >
          <StatusIcon kind={status} />
          <span>{label}</span>
          <Info className="fsr-info-icon" aria-hidden="true" strokeWidth={1.8} />
        </TooltipTrigger>
        <span id={descriptionId} className="sr-only">{tip}</span>
        <TooltipContent role="tooltip" side={tipSide} className="fsr-tip-content">
          {tip}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export function FeatureStatusRow({
  icon,
  name,
  meta,
  status,
  statusLabel,
  tip,
  tipSide = 'top',
}: {
  icon: ReactNode
  name: string
  meta?: ReactNode
  status: FeatureStatusKind
  statusLabel?: string
  tip?: ReactNode
  tipSide?: 'top' | 'bottom'
}) {
  return (
    <li className="fsr-row">
      <div className="fsr-main">
        <span className="fsr-icon" aria-hidden="true">{icon}</span>
        <div className="fsr-copy">
          <span className="fsr-name">{name}</span>
          {meta && <span className="fsr-meta">{meta}</span>}
        </div>
      </div>
      <div className="fsr-status-cell">
        <StatusBadgeWithTip
          featureName={name}
          status={status}
          statusLabel={statusLabel}
          tip={tip}
          tipSide={tipSide}
        />
      </div>
    </li>
  )
}

export function EmailFeatureRows({
  available,
  reason,
  audience = 'owner',
  serviceName,
  indented = false,
  tipSide = 'top',
}: {
  available: boolean
  reason?: EmailUnavailableReason
  audience?: EmailTipAudience
  serviceName?: string
  indented?: boolean
  tipSide?: 'top' | 'bottom'
}) {
  const status: FeatureStatusKind = available ? 'on' : 'cant-use'
  const tips = available ? null : emailStatusTips(reason ?? 'off', audience, serviceName)

  return (
    <ul className={`fsr-list${indented ? ' is-indented' : ''}`}>
      <FeatureStatusRow
        icon={<UserPlus strokeWidth={1.75} />}
        name="Invitation emails"
        status={status}
        tip={tips?.invitations}
        tipSide={tipSide}
      />
      <FeatureStatusRow
        icon={<LockKeyhole strokeWidth={1.75} />}
        name="Password reset emails"
        status={status}
        tip={tips?.resets}
        tipSide={tipSide}
      />
      <FeatureStatusRow
        icon={<MailCheck strokeWidth={1.75} />}
        name="Confirmation emails"
        status={status}
        tip={tips?.confirmations}
        tipSide={tipSide}
      />
    </ul>
  )
}

export function StillWorksRows() {
  return (
    <ul className="fsr-list">
      <FeatureStatusRow
        icon={<Link2 strokeWidth={1.75} />}
        name="Invite links and join codes"
        status="on"
      />
      <FeatureStatusRow
        icon={<KeyRound strokeWidth={1.75} />}
        name="One-time reset links"
        status="on"
      />
    </ul>
  )
}
