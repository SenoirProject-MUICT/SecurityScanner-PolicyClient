import { Button } from '@/components/ui/button'
import { useOpenSettings } from '@/components/shell/open-settings'
import { PlainState } from '../../plain-state'

export function AdminLostAccess() {
  const openSettings = useOpenSettings()
  return (
    <PlainState
      role="status"
      title="You’re no longer the platform owner"
      body="Administration is only available to the platform owner."
      action={
        <Button type="button" variant="outline" size="sm" onClick={() => openSettings('account')}>
          Go to Account
        </Button>
      }
    />
  )
}
