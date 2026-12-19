import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/settings-row'
import { useRepositoryConnections } from '@/libs/repositories/hooks'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useCanConnectGithubApp } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

/** Installation and repository counts are for the current workspace, not the platform totals. */
export function WorkspaceInstallation({ workspaceId }: { workspaceId: string }) {
  const { connections, isLoading, error, refetch } = useRepositoryConnections()
  const { canConnect } = useCanConnectGithubApp()
  const { startConnect, isConnecting } = useConnectGithub()
  const connection = connections[0]
  const count = connection?.repositories.filter((repository) => repository.isLinked).length ?? 0
  const actionClass = 'settings-button settings-button-secondary settings-button-sm'

  return <SettingsRow rowId="workspace-github" label="This workspace" help={connection ? 'Choose which repositories to review in Code review.' : 'Link the GitHub App to this workspace.'}>
    <div className="adm-col">
      {isLoading
        ? <span className="adm-muted" role="status">Checking installation…</span>
        : error
          ? <><span className="adm-muted" role="alert">Couldn’t read this workspace’s installation.</span><div><Button variant="outline" size="sm" className={actionClass} onClick={() => void refetch()}>Try again</Button></div></>
          : connection
            ? <>
                <span>{count === 0 ? 'No repositories linked yet' : `${count} ${count === 1 ? 'repository' : 'repositories'} linked`}</span>
                <div><Button variant="outline" size="sm" className={actionClass} nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>Open code review</Button></div>
              </>
            : <>
                <span className="adm-muted">Not linked yet</span>
                {canConnect
                  ? <div><Button variant="outline" size="sm" className={actionClass} disabled={isConnecting} onClick={() => void startConnect()}>{isConnecting ? 'Opening GitHub…' : 'Continue on GitHub'}</Button></div>
                  : <p className="adm-muted">Ask a workspace owner to finish connecting GitHub.</p>}
              </>}
    </div>
  </SettingsRow>
}
