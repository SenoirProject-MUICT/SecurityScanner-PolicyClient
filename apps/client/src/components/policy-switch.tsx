import { Loader2 } from 'lucide-react'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getPolicyLifecycle, type Policy, type PolicyToggleStatus } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { canTogglePolicyOnList, getShortStatusWord, isPolicyEnded } from '@/libs/policies/library'

const ENDED_HINT = 'Edit it to choose a new date.'

/**
 * Icon and short state word used across the policy list, preview sheet, and phone actions sheet.
 * While a toggle request is in flight, shows a spinner with "Turning on…" / "Turning off…".
 */
export function PolicyStatusWord({
  policy,
  now,
  pendingStatus,
  showEndedHint = false,
  className,
}: {
  policy: Policy
  now: Date
  pendingStatus?: PolicyToggleStatus
  showEndedHint?: boolean
  className?: string
}) {
  if (pendingStatus) {
    return (
      <span className={`st-word is-saving${className ? ` ${className}` : ''}`}>
        <Loader2 className="st-spin animate-spin" aria-hidden="true" />
        <b>{pendingStatus === 'active' ? 'Turning on…' : 'Turning off…'}</b>
      </span>
    )
  }

  const lifecycle = getPolicyLifecycle(policy, now)
  const ended = isPolicyEnded(policy, now)
  const markStatus = ended ? 'inactive' : lifecycle
  const word = getShortStatusWord(policy, lifecycle, now)

  return (
    <span
      className={`st-word is-${markStatus}${className ? ` ${className}` : ''}`}
      title={showEndedHint && ended ? ENDED_HINT : undefined}
    >
      <PolicyStatusMark status={markStatus} />
      <b>{word}</b>
    </span>
  )
}

/**
 * Fixed status spot at the end of a policy row: icon, short word, and (for owners/security admins
 * on approved non-ended policies) the on/off switch. Clicking never opens the policy row.
 */
export function PolicySwitch({
  policy,
  now,
  canToggle,
  pendingStatus,
  offline = false,
  isPendingTurn = false,
  onOpen,
  onToggle,
}: {
  policy: Policy
  now: Date
  canToggle: boolean
  pendingStatus?: PolicyToggleStatus
  offline?: boolean
  isPendingTurn?: boolean
  onOpen?: () => void
  onToggle: (policy: Policy, next: PolicyToggleStatus) => void
}) {
  const displayName = formatPolicyDisplayName(policy.name)
  const ended = isPolicyEnded(policy, now)
  const showSwitch = canToggle && canTogglePolicyOnList(policy, now)
  const checked = pendingStatus ? pendingStatus === 'active' : policy.status === 'active'

  const switchEl = (
    <Switch
      checked={checked}
      disabled={offline || Boolean(pendingStatus)}
      aria-label={`On or off: ${displayName}`}
      onCheckedChange={(nextChecked) => onToggle(policy, nextChecked ? 'active' : 'inactive')}
    />
  )

  return (
    <div
      className="policy-entry-status"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <PolicyStatusWord
        policy={policy}
        now={now}
        pendingStatus={pendingStatus}
        showEndedHint={canToggle && ended}
      />
      <span className="st-ctrl">
        {showSwitch ? (
          offline ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className="st-ctrl-wrap"
                    tabIndex={0}
                    aria-label={`You’re offline. Can’t change ${displayName}`}
                  />
                }
              >
                {switchEl}
              </TooltipTrigger>
              <TooltipContent role="tooltip">You’re offline</TooltipContent>
            </Tooltip>
          ) : (
            switchEl
          )
        ) : isPendingTurn && onOpen ? (
          <Button type="button" variant="outline" size="sm" onClick={onOpen}>
            Review
          </Button>
        ) : null}
      </span>
    </div>
  )
}
