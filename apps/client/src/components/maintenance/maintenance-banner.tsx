import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useIsPlatformOwner, usePlatformMaintenance, useSetPlatformMaintenance } from '@/libs/platform/hooks'
import './maintenance.css'

export function MaintenanceBanner() {
  const { t } = useTranslation()
  const { isPlatformOwner } = useIsPlatformOwner()
  const query = usePlatformMaintenance(isPlatformOwner)
  const save = useSetPlatformMaintenance()

  const data = query.data
  if (!isPlatformOwner || !data?.enabled) return null

  return (
    <div className="maint-banner" role="region" aria-label={t('maintenance.bannerAria')}>
      <span>
        <strong>{t('maintenance.bannerStrong')}</strong>{t('maintenance.bannerRest')}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="maint-banner-action"
        disabled={save.isPending}
        onClick={() =>
          save.mutate({
            enabled: false,
            message: data.message,
            backAt: data.backAt,
            note: null,
            version: data.version,
          })
        }
      >
        {save.isPending ? t('maintenance.turningOff') : t('maintenance.turnOff')}
      </Button>
    </div>
  )
}
