import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import { BRAND } from '@/constants/brand'

export function AboutCard() {
  const { info, isAdmin } = useUpdateInfo()
  const show = useUpdateUiStore((state) => state.show)
  const available = isAdmin && info?.updateAvailable ? info.latest : null
  // Only claim "up to date" after a check that worked.
  const state = !isAdmin || !info?.enabled ? '' : info.checkError ?? (available ? `v${available.version} is available.` : info.latest ? 'You have the latest release.' : 'No release has been published yet.')

  return <Card className="settings-card">
    <CardHeader className="settings-card-heading"><CardTitle>About</CardTitle><CardDescription>The version of {BRAND.name} you are using.</CardDescription></CardHeader>
    <CardContent>
      <div className="settings-connection-status"><span className={`status-dot ${available ? '' : 'is-connected'}`} /><div><strong>Version {APP_BUILD_LABEL.replace(/^v/, '')}</strong>{state && <span>{state}</span>}</div></div>
      <div className="settings-actions"><span />
        <Button variant="outline" onClick={() => show('history')}>What’s new</Button>
        {available && <Button variant="outline" onClick={() => show('update')}>View update</Button>}
      </div>
    </CardContent>
  </Card>
}
