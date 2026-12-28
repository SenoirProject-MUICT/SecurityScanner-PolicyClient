import { useState } from 'react'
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
import { Input } from '@/components/ui/input'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { getPolicyLifecycle, type Policy } from '@/libs/policies'
import {
  bulkUnknownOutcomeMessage,
  partitionForBulkToggle,
  POLICY_BULK_TYPED_CONFIRM_THRESHOLD,
  type PolicyBulkAction,
} from '@/libs/policies/bulk'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getShortStatusWord, isPolicyEnded } from '@/libs/policies/library'

export type BulkConfirmState = {
  action: PolicyBulkAction
  policies: Policy[]
}

export type BulkUnknownOutcomeState = {
  action: PolicyBulkAction
  count: number
  refreshFailed: boolean
}

export function PolicyBulkDialogs({
  confirm,
  busy,
  unknownOutcome,
  now,
  onCloseConfirm,
  onConfirmAction,
  onCloseUnknownOutcome,
}: {
  confirm: BulkConfirmState | null
  busy: boolean
  unknownOutcome: BulkUnknownOutcomeState | null
  now: Date
  onCloseConfirm: () => void
  onConfirmAction: (action: PolicyBulkAction, targets: Policy[]) => void
  onCloseUnknownOutcome: () => void
}) {
  return (
    <>
      {confirm && confirm.action === 'delete' && (
        <BulkDeleteDialog
          policies={confirm.policies}
          busy={busy}
          now={now}
          onClose={onCloseConfirm}
          onConfirm={() => onConfirmAction('delete', confirm.policies)}
        />
      )}

      {confirm && confirm.action !== 'delete' && (
        <BulkToggleDialog
          action={confirm.action}
          policies={confirm.policies}
          busy={busy}
          now={now}
          onClose={onCloseConfirm}
          onConfirm={(eligible) => onConfirmAction(confirm.action, eligible)}
        />
      )}

      <AlertDialog open={Boolean(unknownOutcome)} onOpenChange={(open) => { if (!open) onCloseUnknownOutcome() }}>
        <AlertDialogContent className="blk-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Zentra didn’t answer</AlertDialogTitle>
            <AlertDialogDescription>
              {unknownOutcome &&
                bulkUnknownOutcomeMessage(
                  unknownOutcome.action,
                  unknownOutcome.count,
                  unknownOutcome.refreshFailed,
                )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={onCloseUnknownOutcome}>Go to the list</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function BulkPolicyNameList({ policies, now }: { policies: Policy[]; now: Date }) {
  return (
    <ul className="blk-names">
      {policies.map((policy) => {
        const lifecycle = getPolicyLifecycle(policy, now)
        const markStatus = isPolicyEnded(policy, now) ? 'inactive' : lifecycle
        const word = getShortStatusWord(policy, lifecycle, now)
        return (
          <li key={policy.id}>
            <PolicyStatusMark status={markStatus} />
            <span className="blk-name-text">{formatPolicyDisplayName(policy.name)}</span>
            <small>{word}</small>
          </li>
        )
      })}
    </ul>
  )
}

function BulkToggleDialog({
  action,
  policies,
  busy,
  now,
  onClose,
  onConfirm,
}: {
  action: 'activate' | 'deactivate'
  policies: Policy[]
  busy: boolean
  now: Date
  onClose: () => void
  onConfirm: (eligible: Policy[]) => void
}) {
  const turningOn = action === 'activate'
  const { eligible, notApproved, alreadyTarget } = partitionForBulkToggle(policies, action)
  const verbCap = turningOn ? 'Turn on' : 'Turn off'
  const total = policies.length

  if (eligible.length === 0) {
    let title = `None can be ${turningOn ? 'turned on' : 'turned off'}`
    let description = `None of these can be ${turningOn ? 'turned on' : 'turned off'}. They need approval first.`
    if (notApproved.length === 0 && alreadyTarget.length > 0) {
      title = `All selected are already ${turningOn ? 'on' : 'off'}`
      description = `Choose policies that are ${turningOn ? 'off' : 'on'}.`
    } else if (notApproved.length > 0 && alreadyTarget.length > 0) {
      description = `The selected policies are already ${turningOn ? 'on' : 'off'} or need approval first.`
    }
    return (
      <AlertDialog open onOpenChange={(open) => { if (!open) onClose() }}>
        <AlertDialogContent className="blk-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  const eligibleNoun = eligible.length === 1 ? 'policy' : 'policies'
  const title = `${verbCap} ${eligible.length} ${eligibleNoun}?`
  const description = turningOn
    ? 'They apply now. You can turn them off again at any time.'
    : 'They stop applying now. You can turn them on again at any time.'
  const confirmLabel = busy ? `${turningOn ? 'Turning on' : 'Turning off'}…` : `${verbCap} ${eligible.length} ${eligibleNoun}`

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <AlertDialogContent className="blk-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {notApproved.length > 0 && (
          <div className="blk-skipped">
            <p className="blk-skipped-head">
              {notApproved.length} of your {total} can’t be {turningOn ? 'turned on' : 'turned off'}:
            </p>
            <BulkPolicyNameList policies={notApproved} now={now} />
          </div>
        )}
        {alreadyTarget.length > 0 && (
          <p className="blk-already">
            {alreadyTarget.length} already {turningOn ? 'on' : 'off'} and won’t be changed.
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="primary-action"
            disabled={busy}
            aria-label={confirmLabel}
            onClick={() => onConfirm(eligible)}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function BulkDeleteDialog({
  policies,
  busy,
  now,
  onClose,
  onConfirm,
}: {
  policies: Policy[]
  busy: boolean
  now: Date
  onClose: () => void
  onConfirm: () => void
}) {
  const [typedCount, setTypedCount] = useState('')
  const count = policies.length
  const noun = count === 1 ? 'policy' : 'policies'
  const needsTypedConfirm = count > POLICY_BULK_TYPED_CONFIRM_THRESHOLD
  const matchesCount = !needsTypedConfirm || typedCount.trim() === String(count)
  const confirmLabel = busy ? 'Deleting…' : `Delete ${count} ${noun}`

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <AlertDialogContent className="blk-dialog delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {count} {noun}?</AlertDialogTitle>
          <AlertDialogDescription>
            You can’t get them back. To stop a policy but keep it, turn it off.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <BulkPolicyNameList policies={policies} now={now} />
        {needsTypedConfirm && (
          <label className="blk-field">
            <span>Type {count} to delete them</span>
            <Input
              value={typedCount}
              onChange={(event) => setTypedCount(event.target.value)}
              inputMode="numeric"
              autoComplete="off"
              disabled={busy}
              autoFocus
            />
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            className="confirm-delete"
            disabled={busy || !matchesCount}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
