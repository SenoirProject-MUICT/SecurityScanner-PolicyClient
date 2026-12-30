import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Switch } from '@/components/ui/switch'
import { useReviewSettings } from '@/libs/scan-reviews/hooks'

/** `ready` once what sits above has loaded, so a link to the switch lands where it stays. */
export function ApprovalSetting({ canManage, ready }: { canManage: boolean; ready: boolean }) {
  const { t } = useTranslation('reviews')
  const { settings, failed, refetch, save, saving } = useReviewSettings()
  const row = useRef<HTMLDivElement>(null)
  const { hash } = useLocation()
  const loading = !settings && !failed
  const showLoading = useLoadingIndicator(loading)
  const linked = hash === '#self-approval' && ready && Boolean(settings) && !showLoading
  useEffect(() => {
    if (!linked) return
    const control = row.current?.querySelector<HTMLElement>('[role="switch"]')
    control?.scrollIntoView({ block: 'center' })
    control?.focus({ preventScroll: true })
  }, [linked])

  if (loading || showLoading) return <LoadingStatus visible={showLoading} label={t('securityReviews.selfApproval.loading')}><Skeleton className="loading-detail-copy" /></LoadingStatus>
  if (!settings) return <SettingsUnavailableNotice message={t('securityReviews.selfApproval.loadFailed')} onRetry={() => void refetch()} />

  // Only the stored value: the switch moves once the change is saved.
  const checked = settings.allow_self_approval
  return <div ref={row}>
    <SettingsRow label={t('securityReviews.selfApproval.setting')} help={t('securityReviews.selfApproval.help')} helpId="self-approval-help" htmlFor="self-approval">
      <div className="policy-review-control">
        <Switch id="self-approval" checked={checked} readOnly={!canManage || saving} aria-describedby={canManage ? 'self-approval-help' : 'self-approval-help self-approval-permission'} onCheckedChange={(next) => save(next)} />
        <span role="status">{saving ? t('securityReviews.selfApproval.saving') : <span aria-hidden="true">{checked ? t('securityReviews.selfApproval.on') : t('securityReviews.selfApproval.off')}</span>}</span>
      </div>
      {!canManage && <p className="policy-review-note" id="self-approval-permission">{t('securityReviews.selfApproval.ownerOnly')}</p>}
    </SettingsRow>
  </div>
}
