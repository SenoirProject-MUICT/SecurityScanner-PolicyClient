import { useEffect, useRef } from 'react'
import { GitBranch, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

type RepositoryConnectCardProps = {
  isAdmin: boolean
  isConfigured: boolean
  isConnecting: boolean
  /** Take focus when whatever had it (an alert, a chooser) has just gone away. */
  takeFocus?: boolean
  onConnect: () => void
}

export function RepositoryConnectCard({ isAdmin, isConfigured, isConnecting, takeFocus, onConnect }: RepositoryConnectCardProps) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (takeFocus) buttonRef.current?.focus() }, [takeFocus])

  return <Card>
    <CardHeader>
      <div className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-foreground"><GitBranch aria-hidden="true" className="size-5" /></span>
        <div><CardTitle>Connect GitHub</CardTitle><CardDescription>Bring pull requests into a review queue next to your policies.</CardDescription></div>
      </div>
    </CardHeader>
    <CardContent className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">This is optional. Your policy workspace works fully without GitHub. When connected, PolicyDesk reads pull requests and their checks from the repositories you pick on GitHub. It merges, closes, or reopens a pull request only when someone asks it to, under their own GitHub account.</p>
      {!isAdmin
        ? <p className="text-sm font-medium">Ask a workspace admin to connect GitHub.</p>
        : isConfigured
          ? <div className="flex flex-col items-start gap-2">
              <Button ref={buttonRef} id="connect-github" focusableWhenDisabled className="primary-action aria-disabled:opacity-50" disabled={isConnecting} onClick={onConnect}>{isConnecting ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <GitBranch data-icon="inline-start" />}{isConnecting ? 'Opening GitHub…' : 'Connect GitHub'}</Button>
              <p className="text-sm text-muted-foreground">You approve the access on GitHub, then come straight back here.</p>
            </div>
          : <div className="flex flex-col gap-1 rounded-lg border border-dashed p-4 text-sm">
              <p className="font-medium">GitHub isn’t set up on this server yet.</p>
              <p className="text-muted-foreground">Whoever runs PolicyDesk does this once: run <code className="font-mono text-foreground">pnpm github:setup</code>, then restart the API. Manual steps are in <code className="font-mono text-foreground">apps/backend/README.md</code>.</p>
            </div>}
    </CardContent>
  </Card>
}
