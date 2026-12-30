import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { CheckCircle2, Clock } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { Button } from '@/components/ui/button'
import { useAccountDeletionStatus } from '@/libs/account-deletion/hooks'
import { clearAccountDeletionReceipt, readAccountDeletionReceipt } from '@/libs/account-deletion/receipt'
import '@/components/settings/account/account-safety.css'

function StatusLine({ tone, children }: { tone: 'wait' | 'ok'; children: ReactNode }) {
  return <span className={`safety-status${tone === 'wait' ? ' is-wait' : ''}`} role="status">
    {tone === 'wait' ? <Clock aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
    {children}
  </span>
}

/**
 * Signed-out progress after accepting account deletion. The status receipt stays in session storage
 * (never the URL); without one, the page says the receipt expired and points to the usual help path.
 */
export function AccountDeletedPage() {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const [receipt] = useState(readAccountDeletionReceipt)
  const query = useAccountDeletionStatus(receipt?.statusToken ?? null)
  const state = query.data
  const errorCode = (query.error as { code?: string; status?: number } | null)?.code
  const errorStatus = (query.error as { code?: string; status?: number } | null)?.status
  const lost = !receipt || errorCode === 'receipt_unavailable' || (query.isError && errorStatus === 404)
  const otherError = Boolean(receipt) && query.isError && !lost

  useEffect(() => {
    if (lost && receipt) clearAccountDeletionReceipt()
  }, [lost, receipt])

  function backToSignIn() {
    clearAccountDeletionReceipt()
    navigate('/login', { replace: true })
  }

  const checking = query.isFetching

  return <main className="account-status-page">
    <section className="account-status-card" aria-labelledby="account-status-title">
      <BrandLogo />
      {lost ? <>
        <h1 id="account-status-title">{t('accountDeleted.lostTitle')}</h1>
        <StatusLine tone="wait">{t('accountDeleted.status.expired')}</StatusLine>
        <p>{t('accountDeleted.lostBody')}</p>
        <div className="account-status-actions">
          <Button type="button" onClick={backToSignIn}>{t('accountDeleted.backToSignIn')}</Button>
        </div>
      </> : otherError && !state ? <>
        <h1 id="account-status-title">{t('accountDeleted.errorTitle')}</h1>
        <p>{t('accountDeleted.errorBody')}</p>
        <div className="account-status-actions">
          <Button type="button" disabled={checking} focusableWhenDisabled onClick={() => void query.refetch()}>{checking ? t('accountDeleted.checking') : t('accountDeleted.tryAgain')}</Button>
          <Button type="button" variant="outline" onClick={backToSignIn}>{t('accountDeleted.backToSignIn')}</Button>
        </div>
      </> : state === 'deleted' ? <>
        <h1 id="account-status-title">{t('accountDeleted.deletedTitle')}</h1>
        <StatusLine tone="ok">{t('accountDeleted.status.complete')}</StatusLine>
        <p>{t('accountDeleted.deletedBody')}</p>
        <div className="account-status-actions">
          <Button type="button" onClick={backToSignIn}>{t('accountDeleted.backToSignIn')}</Button>
        </div>
      </> : state === 'delayed' ? <>
        <h1 id="account-status-title">{t('accountDeleted.slowTitle')}</h1>
        <StatusLine tone="wait">{t('accountDeleted.status.signedOut')}</StatusLine>
        <p>{t('accountDeleted.slowBody')}</p>
        <div className="account-status-actions">
          <Button type="button" disabled={checking} focusableWhenDisabled onClick={() => void query.refetch()}>{checking ? t('accountDeleted.checking') : t('accountDeleted.checkStatus')}</Button>
        </div>
      </> : <>
        <h1 id="account-status-title">{t('accountDeleted.deletingTitle')}</h1>
        <StatusLine tone="wait">{t('accountDeleted.status.signedOut')}</StatusLine>
        <p>{t('accountDeleted.deletingBody')}</p>
        <div className="account-status-actions">
          <Button type="button" disabled={checking} focusableWhenDisabled onClick={() => void query.refetch()}>{checking ? t('accountDeleted.checking') : t('accountDeleted.checkStatus')}</Button>
        </div>
      </>}
    </section>
  </main>
}
