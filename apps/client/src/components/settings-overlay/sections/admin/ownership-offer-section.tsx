import { useState } from 'react'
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
          setErrorMessage('This request has expired.')
          void offerQuery.refetch()
          return
        }
        if (error.status === HttpStatus.NotFound) {
          setErrorMessage('This request is no longer available.')
          void offerQuery.refetch()
          return
        }
      }
      setErrorMessage('Couldn’t complete the request. Check your connection and try again.')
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
        setErrorMessage('This request has expired.')
        void offerQuery.refetch()
        return
      }
      setErrorMessage('Couldn’t decline the request. Check your connection and try again.')
    }
  }

  if (offerQuery.isPending && !offer) {
    return (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">Loading ownership request</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '44%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '68%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '52%' }} />
      </div>
    )
  }

  if (!offer) {
    return (
      <PlainState
        title="No pending ownership request"
        body="There isn’t an active request to become the platform owner."
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => openSettings('account')}>
            Go to Account
          </Button>
        }
      />
    )
  }

  return <>
    <header className="so-section-head">
      <h2 id="so-heading-ownership-offer" tabIndex={-1}>Become the platform owner?</h2>
      <p>
        {offer.fromName} asked you to take over this Zentra. The request expires on {formatLongDate(offer.expiresAt)}.
      </p>
    </header>

    <ul className="adm-plain-list">
      <li>Update Zentra</li>
      <li>Connect or replace the GitHub App</li>
      <li>Change rate limits, feature flags and maintenance mode</li>
    </ul>

    <p className="adm-muted" style={{ marginTop: 12, maxWidth: '56ch' }}>
      You won’t get into any workspace you aren’t a member of. {offer.fromName} stops being the platform owner when you accept.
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
          {acceptMutation.isPending ? 'Accepting…' : 'Accept and become owner'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => void handleDecline()}
        >
          {declineMutation.isPending ? 'Declining…' : 'Decline'}
        </Button>
      </div>
    </div>
  </>
}
