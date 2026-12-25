import { Button } from '@/components/ui/button'
import { useOpenSettings } from '@/components/shell/open-settings'
import { useOwnershipOffer, usePlatformRole } from '@/libs/platform/hooks'
import '@/components/settings-overlay/sections/admin/admin.css'
import '@/components/settings/settings-button.css'

/** Top shell banner shown only to someone who has a pending platform ownership transfer offer. */
export function OfferBanner() {
  const { isPlatformOwner } = usePlatformRole()
  const { data: offer } = useOwnershipOffer()
  const openSettings = useOpenSettings()

  if (!offer || isPlatformOwner) return null

  return (
    <div className="adm-offer-banner" role="region" aria-label="Platform ownership request">
      <span>
        <strong>{offer.fromName}</strong> asked you to become the platform owner of this Zentra.
      </span>
      <Button
        type="button"
        size="sm"
        className="adm-offer-banner-action settings-button settings-button-primary settings-button-sm"
        onClick={() => openSettings('ownership-offer')}
      >
        Review
      </Button>
    </div>
  )
}
