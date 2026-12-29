import { useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t, i18n } = useTranslation('policies')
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
            <AlertDialogTitle>{t('policyBulk.unknownTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {unknownOutcome &&
                bulkUnknownOutcomeMessage(
                  unknownOutcome.action,
                  unknownOutcome.count,
                  unknownOutcome.refreshFailed,
                  i18n.language,
                )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={onCloseUnknownOutcome}>{t('policyBulk.goToList')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function BulkPolicyNameList({ policies, now }: { policies: Policy[]; now: Date }) {
  const { i18n } = useTranslation('policies')
  return (
    <ul className="blk-names">
      {policies.map((policy) => {
        const lifecycle = getPolicyLifecycle(policy, now)
        const markStatus = isPolicyEnded(policy, now) ? 'inactive' : lifecycle
        const word = getShortStatusWord(policy, lifecycle, now, i18n.language)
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
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const turningOn = action === 'activate'
  const { eligible, notApproved, alreadyTarget } = partitionForBulkToggle(policies, action)
  const total = policies.length

  if (eligible.length === 0) {
    let title = t(turningOn ? 'policyBulk.toggle.noneTurnOnTitle' : 'policyBulk.toggle.noneTurnOffTitle')
    let description = t(turningOn ? 'policyBulk.toggle.noneTurnOnDesc' : 'policyBulk.toggle.noneTurnOffDesc')
    if (notApproved.length === 0 && alreadyTarget.length > 0) {
      title = t(turningOn ? 'policyBulk.toggle.alreadyOnTitle' : 'policyBulk.toggle.alreadyOffTitle')
      description = t(turningOn ? 'policyBulk.toggle.chooseOff' : 'policyBulk.toggle.chooseOn')
    } else if (notApproved.length > 0 && alreadyTarget.length > 0) {
      description = t(turningOn ? 'policyBulk.toggle.alreadyOnOrNeed' : 'policyBulk.toggle.alreadyOffOrNeed')
    }
    return (
      <AlertDialog open onOpenChange={(open) => { if (!open) onClose() }}>
        <AlertDialogContent className="blk-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('actions.close')}</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  const title = eligible.length === 1
    ? t(turningOn ? 'policyBulk.toggle.titleOneOn' : 'policyBulk.toggle.titleOneOff')
    : t(turningOn ? 'policyBulk.toggle.titleManyOn' : 'policyBulk.toggle.titleManyOff', { n: eligible.length })
  const description = t(turningOn ? 'policyBulk.toggle.descOn' : 'policyBulk.toggle.descOff')
  const confirmLabel = busy
    ? t(turningOn ? 'policyBulk.toggle.confirmBusyOn' : 'policyBulk.toggle.confirmBusyOff')
    : eligible.length === 1
      ? t(turningOn ? 'policyBulk.toggle.confirmOneOn' : 'policyBulk.toggle.confirmOneOff')
      : t(turningOn ? 'policyBulk.toggle.confirmManyOn' : 'policyBulk.toggle.confirmManyOff', { n: eligible.length })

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
              {t(turningOn ? 'policyBulk.toggle.skippedCanTurnOn' : 'policyBulk.toggle.skippedCanTurnOff', { skipped: notApproved.length, total })}
            </p>
            <BulkPolicyNameList policies={notApproved} now={now} />
          </div>
        )}
        {alreadyTarget.length > 0 && (
          <p className="blk-already">
            {t(turningOn ? 'policyBulk.toggle.alreadyOnNote' : 'policyBulk.toggle.alreadyOffNote', { n: alreadyTarget.length })}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{tCommon('actions.cancel')}</AlertDialogCancel>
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
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const [typedCount, setTypedCount] = useState('')
  const count = policies.length
  const needsTypedConfirm = count > POLICY_BULK_TYPED_CONFIRM_THRESHOLD
  const matchesCount = !needsTypedConfirm || typedCount.trim() === String(count)
  const confirmLabel = busy
    ? t('policyBulk.delete.deleting')
    : count === 1
      ? t('policyBulk.delete.confirmOne')
      : t('policyBulk.delete.confirmMany', { n: count })

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <AlertDialogContent className="blk-dialog delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{count === 1 ? t('policyBulk.delete.titleOne') : t('policyBulk.delete.titleMany', { n: count })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('policyBulk.delete.description')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <BulkPolicyNameList policies={policies} now={now} />
        {needsTypedConfirm && (
          <label className="blk-field">
            <span>{t('policyBulk.delete.typeCount', { n: count })}</span>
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
          <AlertDialogCancel disabled={busy}>{tCommon('actions.cancel')}</AlertDialogCancel>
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
