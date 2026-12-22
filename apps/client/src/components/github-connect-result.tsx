import { useEffect, useRef } from 'react'
import { AlertCircle, GitBranch, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { PrivateAppNote } from '@/components/github/private-app-note'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { usePendingInstallations, useRepositoryConnectionActions } from '@/libs/repositories/hooks'
import type { GithubCallbackOutcome } from '@/libs/repositories/callback'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'

type FailedOutcome = Extract<GithubCallbackOutcome, { kind: 'error' }>

/** Why GitHub sent the user back without a connection. Stays on screen, unlike a toast. */
export function GithubConnectError({ outcome, onDismiss }: { outcome: FailedOutcome; onDismiss: () => void }) {
  const { canConnectGitHub } = useWorkspacePermissions()
  const { startConnect, isConnecting } = useConnectGithub()
  const otherAccount = outcome.reason === 'already_connected' || outcome.reason === 'installation_not_accessible'
  const canRetry = canConnectGitHub && outcome.reason !== 'not_admin' && outcome.reason !== 'approval_requested'
  return <Alert variant="destructive" className="mb-4">
    <AlertCircle />
    <AlertTitle>Could not connect GitHub</AlertTitle>
    <AlertDescription className="flex flex-col items-start gap-3">
      <span>{outcome.message}</span>
      <span className="flex flex-wrap gap-2">
        {canRetry && <Button size="sm" variant="outline" focusableWhenDisabled className="aria-disabled:opacity-50" disabled={isConnecting} onClick={() => void startConnect({ newAccount: otherAccount })}>{otherAccount ? 'Install on another account' : 'Try again'}</Button>}
        <Button size="sm" variant="ghost" onClick={onDismiss}><X data-icon="inline-start" />Dismiss</Button>
      </span>
    </AlertDescription>
  </Alert>
}

/**
 * Finishes connecting after the app was installed on GitHub. The API links an account only for the
 * signed-in user who clicked Connect GitHub, so someone else who followed their link gets an error.
 */
export function GithubFinishConnect({ token, installationId, onDone }: { token: string; installationId: number; onDone: () => void }) {
  const { linkInstallation } = useRepositoryConnectionActions()
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    void linkInstallation({ token, installationId }).then(
      () => toast.success('GitHub connected', { id: 'github-callback', description: 'Your repositories are importing now.' }),
      (cause) => toast.error('Could not connect GitHub', { id: 'github-callback', description: cause instanceof Error ? cause.message : 'Please try again.', duration: 15000 }),
    ).finally(onDone)
  }, [linkInstallation, token, installationId, onDone])

  return <p role="status" className="mb-4 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />Finishing the connection…</p>
}

/** Shown when the app is already installed on GitHub: pick the account to bring into this workspace. */
export function GithubAccountChoice({ token, onDone }: { token: string; onDone: () => void }) {
  const { installations, isLoading, error } = usePendingInstallations(token)
  const { linkInstallation, linkingInstallationId } = useRepositoryConnectionActions()
  const { startConnect, isConnecting } = useConnectGithub()

  async function choose(installationId: number) {
    try {
      await linkInstallation({ token, installationId })
      toast.success('GitHub connected', { description: 'Your repositories are importing now.' })
      onDone()
    } catch (cause) { toast.error('Could not connect GitHub', { description: cause instanceof Error ? cause.message : 'Please try again.' }) }
  }

  return <Card className="mb-4">
    <CardHeader>
      <CardTitle>Choose a GitHub account</CardTitle>
      <CardDescription>The app is already installed on GitHub. Members of this workspace will see the pull requests of the account you connect. An account is listed only if you can see every repository selected for the app there.</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-3">
      {isLoading && <Skeleton className="h-12 w-full" aria-label="Loading GitHub accounts" />}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <PrivateAppNote className="text-sm" />
      {installations.length > 0 && <ul className="flex flex-col gap-2">{installations.map((installation) => <li key={installation.installationId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
        <span className="min-w-0 [overflow-wrap:anywhere]"><span className="block font-medium">{installation.accountLogin}</span><span className="text-sm text-muted-foreground">{installation.accountType === 'Organization' ? 'Organization' : 'Personal account'}</span></span>
        <Button focusableWhenDisabled className="primary-action max-w-full min-w-0 aria-disabled:opacity-50" disabled={linkingInstallationId !== null} onClick={() => void choose(installation.installationId)}>
          {linkingInstallationId === installation.installationId ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <GitBranch data-icon="inline-start" />}<span className="truncate">Connect {installation.accountLogin}</span>
        </Button>
      </li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" focusableWhenDisabled className="aria-disabled:opacity-50" disabled={isConnecting} onClick={() => void startConnect({ newAccount: true })}>Install on another account</Button>
        <Button variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
      </div>
    </CardContent>
  </Card>
}
