import { Button } from '@/components/ui/button'
import { useIsPlatformOwner, usePlatformMaintenance, useSetPlatformMaintenance } from '@/libs/platform/hooks'
import './maintenance.css'

export function MaintenanceBanner() {
  const { isPlatformOwner } = useIsPlatformOwner()
  const query = usePlatformMaintenance(isPlatformOwner)
  const save = useSetPlatformMaintenance()

  const data = query.data
  if (!isPlatformOwner || !data?.enabled) return null

  return (
    <div className="maint-banner" role="region" aria-label="Maintenance mode is on">
      <span>
        <strong>Maintenance mode is on.</strong> Only you can use Zentra right now.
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
        {save.isPending ? 'Turning off…' : 'Turn off'}
      </Button>
    </div>
  )
}
