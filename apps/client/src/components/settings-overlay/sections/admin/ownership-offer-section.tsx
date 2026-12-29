import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useOpenSettings } from '@/components/shell/open-settings'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { formatLongDate } from '@/libs/platform/format'
import {
  useAcceptOwnershipOffer,
  useDeclineOwnershipOffer,
  useOwnershipOffer,
} from '@/libs/platform/hooks'
import type { OwnershipOffer } from '@/libs/platform/types'
import { PlainState } from '../../plain-state'
import './admin.css'
import '@/components/settings/settings-button.css'

export default function OwnershipOfferSection() {
  const { t } = useTranslation('settings')
  const offerQuery = useOwnershipOffer()
  const acceptMutation = useAcceptOwnershipOffer()
  const declineMutation = useDeclineOwnershipOffer()
  const openSettings = useOpenSettings()

  const [snapshot, setSnapshot] = useState<OwnershipOffer | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const offer = offerQuery.data ?? snapshot
  const busy = acceptMutation.isPending || declineMutation.isPending

  async function handleAccept() {
    if (!offer || busy) return
    setSnapshot(offer)
    setErrorMessage(null)
    try {
      await acceptMutation.mutateAsync(offer.id)
      openSettings('admin-owner')
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === HttpStatus.Gone) {
          setErrorMessage(t('admin.ownershipOffer.expired'))
          void offerQuery.refetch()
          return
        }
        if (error.status === HttpStatus.NotFound) {
          setErrorMessage(t('admin.ownershipOffer.gone'))
          void offerQuery.refetch()
          return
        }
      }
      setErrorMessage(t('admin.ownershipOffer.failed'))
    }
  }

  async function handleDecline() {
    if (!offer || busy) return
    setSnapshot(offer)
    setErrorMessage(null)
    try {
      await declineMutation.mutateAsync(offer.id)
      openSettings('account')
    } catch (error) {
      if (error instanceof ApiError && error.status === HttpStatus.Gone) {
        setErrorMessage(t('admin.ownershipOffer.expired'))
        void offerQuery.refetch()
        return
      }
      setErrorMessage(t('admin.ownershipOffer.declineFailed'))
    }
  }

  if (offerQuery.isPending && !offer) {
    return (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">{t('admin.ownershipOffer.loading')}</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '44%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '68%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '52%' }} />
      </div>
    )
  }

  if (!offer) {
    return (
      <PlainState
        title={t('admin.ownershipOffer.noRequestTitle')}
        body={t('admin.ownershipOffer.noRequestBody')}
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => openSettings('account')}>
            {t('admin.ownershipOffer.goToAccount')}
          </Button>
        }
      />
    )
  }

  return <>
    <header className="so-section-head">
      <h2 id="so-heading-ownership-offer" tabIndex={-1}>{t('admin.ownershipOffer.title')}</h2>
      <p>
        {t('admin.ownershipOffer.summary', { name: offer.fromName, date: formatLongDate(offer.expiresAt) })}
      </p>
    </header>

    <ul className="adm-plain-list">
      <li>{t('admin.ownershipOffer.update')}</li>
      <li>{t('admin.ownershipOffer.github')}</li>
      <li>{t('admin.ownershipOffer.limits')}</li>
    </ul>

    <p className="adm-muted" style={{ marginTop: 12, maxWidth: '56ch' }}>
      {t('admin.ownershipOffer.note', { name: offer.fromName })}
    </p>

    {errorMessage && (
      <p className="adm-field-error" style={{ marginTop: 14 }} role="alert">{errorMessage}</p>
    )}

    <div className="adm-act">
      <div className="adm-act-btns">
        <Button
          type="button"
          className="settings-button settings-button-primary"
          disabled={busy}
          onClick={() => void handleAccept()}
        >
          {acceptMutation.isPending ? t('admin.ownershipOffer.accepting') : t('admin.ownershipOffer.accept')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => void handleDecline()}
        >
          {declineMutation.isPending ? t('admin.ownershipOffer.declining') : t('admin.ownershipOffer.decline')}
        </Button>
      </div>
    </div>
  </>
}
