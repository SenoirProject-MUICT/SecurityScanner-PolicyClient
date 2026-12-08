import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { UpdateDialog } from '@/components/update-dialog'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { APP_VERSION } from '@/libs/updates/version'
import { BRAND } from '@/constants/brand'

export function AboutCard() {
  const { info, workspaceId, isAdmin } = useUpdateInfo()
  const [open, setOpen] = useState(false)
  const available = isAdmin && info?.updateAvailable ? info.latest : null
  // Only claim "up to date" after a check that worked.
  const state = !isAdmin || !info?.enabled ? '' : info.checkError ?? (available ? `v${available.version} is available.` : info.latest ? 'You have the latest release.' : 'No release has been published yet.')

  return <Card className="settings-card">
    <CardHeader className="settings-card-heading"><CardTitle>About</CardTitle><CardDescription>The version of {BRAND.name} you are using.</CardDescription></CardHeader>
    <CardContent>
      <div className="settings-connection-status"><span className={`status-dot ${available ? '' : 'is-connected'}`} /><div><strong>Version {APP_VERSION}</strong>{state && <span>{state}</span>}</div></div>
      {available && info && <>
        <div className="settings-actions"><span /><Button variant="outline" onClick={() => setOpen(true)}>View update</Button></div>
        <UpdateDialog info={info} workspaceId={workspaceId} open={open} onOpenChange={setOpen} />
      </>}
    </CardContent>
  </Card>
}
