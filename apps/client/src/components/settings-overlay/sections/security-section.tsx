import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { CheckCircle2, Clock, MinusCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { getApiErrorMeta } from '@/libs/auth/account-proofs'
import { useMfaStatus } from '@/libs/two-step/hooks'
import {
  consumeBackupSignInNotice,
  formatBangkokDateTime,
  formatRemainingCountdown,
} from '@/libs/two-step/format'
import {
  CancelRecoveryDialog,
  TwoStepDisableDialog,
  TwoStepEnrollDialog,
  TwoStepRegenerateDialog,
  type SecurityDialogKind,
} from '@/components/two-step/two-step-dialogs'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import '@/components/two-step/two-step.css'

export default function SecuritySection() {
  const { t, i18n } = useTranslation('settings')
  const navigate = useNavigate()
  const section = sectionById('security')
  const query = useMfaStatus()
  const [dialog, setDialog] = useState<SecurityDialogKind>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [backupNotice] = useState<number | null>(() => consumeBackupSignInNotice())

  const pendingRecovery = query.data?.pendingRecovery ?? null

  useEffect(() => {
    if (!pendingRecovery) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [pendingRecovery])

  const header = <SectionHeader section={section} />

  if (query.isPending) {
    return (
      <>
        {header}
        <div className="mfa-skeleton" aria-busy="true" aria-label={t('twoStep.loading')}>
          <Skeleton style={{ height: 22, width: '65%' }} />
          <Skeleton style={{ height: 14, width: '45%' }} />
          <Skeleton style={{ height: 22, width: '58%' }} />
          <Skeleton style={{ height: 14, width: '38%' }} />
        </div>
      </>
    )
  }

  if (query.isError || !query.data) {
    const meta = getApiErrorMeta(query.error)
    if (meta.code === 'https_required') {
      return (
        <>
          {header}
          <StateView
            kind="no-access"
            size="section"
            headingLevel={3}
            title={t('twoStep.https.title')}
            description={t('twoStep.https.description')}
            action={{ label: t('twoStep.tryAgain'), onClick: () => void query.refetch() }}
          />
        </>
      )
    }
    return (
      <>
        {header}
        <StateView
          kind="error"
          size="section"
          headingLevel={3}
          title={t('twoStep.unavailable.title')}
          description={t('twoStep.unavailable.description')}
          action={{ label: t('twoStep.tryAgain'), onClick: () => void query.refetch() }}
        />
      </>
    )
  }

  const status = query.data
  const canEnroll = status.enrolled || status.mustReEnroll || status.requiredByPlatform || status.setupAllowed
  const disableBlocked = status.requiredByWorkspace || status.requiredByPlatform

  return (
    <>
      {header}

      {backupNotice !== null && (
        <div className="mfa-inline-notice" role="status">
          <div className="mfa-inline-notice-body">
            <span className="mfa-status is-wait">
              <Clock aria-hidden="true" />
              {t('twoStep.backupSignInNoticeTitle')}
            </span>
            <p>{t('twoStep.backupSignInNoticeBody', { count: backupNotice })}</p>
          </div>
        </div>
      )}

      {pendingRecovery && (
        <div className="mfa-inline-notice" role="status" data-pending-recovery={pendingRecovery.referenceCode}>
          <div className="mfa-inline-notice-body">
            <span className="mfa-status is-wait">
              <Clock aria-hidden="true" />
              {t('twoStep.recovery.pendingStatus')}
            </span>
            <p>
              {t('twoStep.recovery.pendingBody', {
                when: formatBangkokDateTime(pendingRecovery.completesAt, i18n.language),
              })}
            </p>
            <div className="mfa-inline-notice-meta">
              <code className="mfa-ref">{pendingRecovery.referenceCode}</code>
              <span className="mfa-countdown">
                {t('twoStep.recovery.remaining', {
                  time: formatRemainingCountdown(pendingRecovery.completesAt, nowMs),
                })}
              </span>
            </div>
          </div>
          {pendingRecovery.state === 'scheduled' && (
            <Button type="button" variant="destructive" size="sm" onClick={() => setDialog('cancel-recovery')}>
              {t('twoStep.recovery.cancelButton')}
            </Button>
          )}
        </div>
      )}

      {!status.enrolled && !canEnroll ? (
        <StateView
          kind="empty"
          size="section"
          headingLevel={3}
          title={t('twoStep.closed.title')}
          description={t('twoStep.closed.description')}
          action={{ label: t('twoStep.tryAgain'), onClick: () => void query.refetch() }}
        />
      ) : !status.enrolled ? (
        <div className="mfa-rows">
          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('twoStep.title')}</strong>
              <p>{t('twoStep.offDescription')}</p>
            </div>
            <div className="mfa-row-actions">
              <span className="mfa-status is-muted">
                <MinusCircle aria-hidden="true" />
                {t('twoStep.statusOff')}
              </span>
              <Button type="button" className="primary-action" onClick={() => setDialog('enroll')}>
                {t('twoStep.setupButton')}
              </Button>
            </div>
          </div>
          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('twoStep.backup.rowTitle')}</strong>
              <p>{t('twoStep.backup.availableAfter')}</p>
            </div>
          </div>
          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('twoStep.helpRow.title')}</strong>
              <p>{t('twoStep.helpRow.description')}</p>
            </div>
            <div className="mfa-row-actions">
              <Link className="mfa-link-btn" to="/mfa-help">
                {t('twoStep.helpRow.link')}
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <div className="mfa-rows">
          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('twoStep.authenticatorRow.title')}</strong>
              <p>{t('twoStep.authenticatorRow.description')}</p>
            </div>
            <div className="mfa-row-actions">
              <span className="mfa-status">
                <CheckCircle2 aria-hidden="true" />
                {t('twoStep.statusOn')}
              </span>
              <Button type="button" variant="outline" onClick={() => setDialog('replace')}>
                {t('twoStep.replace.button')}
              </Button>
            </div>
          </div>

          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('twoStep.backup.rowTitle')}</strong>
              <p>
                {status.backupCodesGeneratedAt
                  ? t('twoStep.backup.remainingWithDate', {
                      count: status.backupCodesRemaining,
                      date: formatBangkokDateTime(status.backupCodesGeneratedAt, i18n.language),
                    })
                  : t('twoStep.backup.remainingOnly', { count: status.backupCodesRemaining })}
              </p>
            </div>
            <div className="mfa-row-actions">
              <Button type="button" variant="outline" onClick={() => setDialog('regen')}>
                {t('twoStep.regen.button')}
              </Button>
            </div>
          </div>

          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{t('twoStep.disable.rowTitle')}</strong>
              <p>
                {disableBlocked
                  ? t(status.requiredByPlatform ? 'twoStep.disable.blockedPlatform' : 'twoStep.disable.blockedWorkspace')
                  : t('twoStep.disable.rowDescription')}
              </p>
            </div>
            <div className="mfa-row-actions">
              <Button
                type="button"
                variant="destructive"
                disabled={disableBlocked}
                onClick={() => setDialog('disable')}
              >
                {t('twoStep.disable.button')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <TwoStepEnrollDialog
        open={dialog === 'enroll' || dialog === 'replace'}
        mode={dialog === 'replace' ? 'replace' : 'enroll'}
        onOpenChange={(next) => { if (!next) setDialog(null) }}
        onCompleted={() => {
          void query.refetch()
          toast.success(dialog === 'replace' ? t('twoStep.toast.replaced') : t('twoStep.toast.enabled'))
        }}
      />

      <TwoStepRegenerateDialog
        open={dialog === 'regen'}
        onOpenChange={(next) => { if (!next) setDialog(null) }}
        onCompleted={() => {
          void query.refetch()
          toast.success(t('twoStep.toast.regenerated'))
        }}
      />

      <TwoStepDisableDialog
        open={dialog === 'disable'}
        onOpenChange={(next) => { if (!next) setDialog(null) }}
        onDisabled={() => {
          toast.success(t('twoStep.toast.disabled'))
          navigate('/login', { replace: true })
        }}
      />

      <CancelRecoveryDialog
        open={dialog === 'cancel-recovery'}
        recovery={pendingRecovery}
        onOpenChange={(next) => { if (!next) setDialog(null) }}
        onCancelled={() => {
          void query.refetch()
          toast.success(t('twoStep.toast.recoveryCancelled'))
        }}
      />
    </>
  )
}
