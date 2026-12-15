import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { GitPullRequest, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BRAND } from '@/constants/brand'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

type RepositoryConnectCardProps = {
  canManage: boolean
  isConfigured: boolean
  isConnecting: boolean
  /** Take focus when whatever had it (an alert, a chooser) has just gone away. */
  takeFocus?: boolean
  onConnect: () => void
}

export function RepositoryConnectCard({ canManage, isConfigured, isConnecting, takeFocus, onConnect }: RepositoryConnectCardProps) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (takeFocus) buttonRef.current?.focus() }, [takeFocus])

  return <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-9 text-center">
    <h2 className="text-[15px] font-medium">Connect GitHub</h2>
    <p className="max-w-[56ch] text-muted-foreground">Bring pull requests into a review queue next to your policies. {BRAND.name} reads pull requests and their checks from the repositories you pick on GitHub. It merges, closes, or reopens a pull request only when someone asks it to, under their own GitHub account.</p>
    {!canManage
      ? <p className="font-medium">Ask the workspace owner to connect GitHub.</p>
      : isConfigured
        ? <>
            <Button ref={buttonRef} id="connect-github" focusableWhenDisabled className="rounded-full px-3.5 aria-disabled:opacity-50 max-sm:h-11" disabled={isConnecting} onClick={onConnect}>{isConnecting ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <GitPullRequest aria-hidden="true" data-icon="inline-start" />}{isConnecting ? 'Opening GitHub…' : 'Connect GitHub'}</Button>
            <p className="text-muted-foreground">You approve the access on GitHub, then come straight back here.</p>
          </>
        : <div className="flex max-w-[56ch] flex-col gap-1 [overflow-wrap:anywhere]">
            <p className="font-medium">GitHub isn’t set up on this server yet.</p>
            <p className="text-muted-foreground">An owner connects GitHub once, from <Link className="underline underline-offset-2" to={withWorkspaceId('/app-settings', workspaceId)}>App settings</Link>.</p>
          </div>}
    <p className="text-muted-foreground">Optional: your policy workspace works fully without GitHub.</p>
  </div>
}
