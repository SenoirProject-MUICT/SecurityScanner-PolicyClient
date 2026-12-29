import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { SettingsRow } from '@/components/settings/settings-row'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'

export function PolicyReviewSettings() {
  const { t, i18n } = useTranslation('policies')
  const { reviewStatus, settings, refetch, isFetching, setPolicyReview, isSaving } = useWorkspaceSettings()
  const [confirmOff, setConfirmOff] = useState(false)
  const enabled = settings?.policyReviewEnabled ?? false
  const canManage = settings?.canManage ?? false

  async function save(next: boolean) {
    try {
      const { returnedToDraftCount: returned } = await setPolicyReview(next)
      toast.success(next ? t('policyReview.turnedOn') : t('policyReview.turnedOff'), returned ? { description: t('policyReview.returnedToDraft', { policies: countPolicies(returned) }) } : undefined)
    } catch (cause) {
      toast.error(t('policyReview.changeFailed'), { description: cause instanceof Error ? cause.message : t('policyDetail.common.pleaseTryAgain') })
    }
  }

  function change(next: boolean) {
    if (next) { void save(true); return }
    // Count again so the confirmation reflects what is waiting right now.
    void refetch()
    setConfirmOff(true)
  }

  const help = enabled ? t('policyReview.helpOn') : t('policyReview.helpOff')
  return <>
    {!settings
      ? reviewStatus === 'unavailable'
        ? <SettingsUnavailableNotice message={t('policyReview.unavailable')} onRetry={() => void refetch()} />
        : <Skeleton className="loading-detail-copy" aria-label={t('policyReview.loading')} />
      : <SettingsRow label={t('policyReview.requireApproval')} help={help} helpId="policy-review-help" htmlFor="policy-review">
        <div className="policy-review-control">
          <Switch id="policy-review" checked={enabled} readOnly={!canManage || isSaving} onCheckedChange={change} aria-describedby={canManage ? 'policy-review-help' : 'policy-review-help policy-review-permission'} />
          <span aria-hidden="true">{enabled ? t('status.word.on') : t('status.word.off')}</span>
        </div>
        {!canManage && <p className="policy-review-note" id="policy-review-permission">{t('policyReview.ownerOnly')}</p>}
      </SettingsRow>}
    <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}><AlertDialogContent className="delete-dialog">
      <AlertDialogHeader><AlertDialogTitle>{t('policyReview.turnOffTitle')}</AlertDialogTitle><AlertDialogDescription>{reviewStatus === 'unavailable' ? t('policyReview.turnOffUnavailable') : isFetching || !settings ? t('policyReview.checkingWaiting') : describeImpact(settings.pendingCount, settings.rejectedCount, i18n.language)}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>{t('policyReview.keepOn')}</AlertDialogCancel><AlertDialogAction disabled={isFetching || isSaving || !settings} onClick={() => { setConfirmOff(false); void save(false) }}>{t('policyReview.turnOffConfirm')}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </>
}

function describeImpact(pending: number, rejected: number, language?: string) {
  const t = i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
  const total = pending + rejected
  const parts = [
    pending && t('policyReview.impactPending', { n: pending }),
    rejected && t('policyReview.impactRejected', { n: rejected }),
  ].filter(Boolean).join(` ${t('policyReview.and')} `)
  const affected = total
    ? t('policyReview.impactAffected', { policies: countPolicies(total, language), parts })
    : t('policyReview.impactNone')
  return `${affected} ${t('policyReview.impactSuffix')}`
}

function countPolicies(count: number, language?: string) {
  return i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')(count === 1 ? 'policyReview.countOne' : 'policyReview.countMany', { n: count })
}
