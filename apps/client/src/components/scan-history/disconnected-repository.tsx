import { PageHeading } from '@/components/page-heading'
import { StateNotice, type StateViewAction } from '@/components/state-view/state-view'
import { goneBecause, onDate, ownConnection } from '@/libs/disconnected-history/format'
import type { DisconnectedRepository } from '@/libs/disconnected-history/types'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import type { RepositoryConnection } from '@/libs/repositories'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canConnectGitHub, isWorkspaceOwner } from '@/libs/workspaces/permissions'
import { DeleteHistory } from './delete-history'
import { ScanHistory } from './scan-history'

/** A repository Zentra can no longer read: one notice on why, then everything it kept. */
export function DisconnectedRepositoryView({ repository, connections, onRetry }: { repository: DisconnectedRepository; connections: RepositoryConnection[] | null; onRetry: () => void }) {
  const { role } = useWorkspaceRole()
  const { startConnect, isConnecting } = useConnectGithub()
  const notice = connections
    ? noticeFor(repository, connections, canConnectGitHub(role), { label: 'Connect GitHub', busy: isConnecting, disabled: isConnecting, onClick: () => void startConnect() })
    : { message: 'This history is read-only. The GitHub connection couldn’t be checked just now.', action: { label: 'Try again', onClick: onRetry } }
  const left = repository.disconnected_reason === 'repository_removed' ? 'Removed from the GitHub App' : 'Disconnected'

  return <div className="w-full">
    <PageHeading title={<span className="[overflow-wrap:anywhere]">{repository.name}</span>}
      description={<span className="flex flex-wrap items-center gap-x-1.5">{repository.account_login && <><span>{repository.account_login}</span><span aria-hidden="true">·</span></>}<span>{left} {onDate(repository.disconnected_at)}</span></span>}
      actions={isWorkspaceOwner(role) ? <DeleteHistory repository={repository} /> : undefined} />
    {role && <div className="mb-4"><StateNotice message={notice.message} action={notice.action} className="max-sm:[&_.state-notice-action]:min-h-11" /></div>}
    <ScanHistory key={repository.id} repositoryId={repository.id} onHold emptyDescription="Nothing was scanned in this repository before it was disconnected." />
  </div>
}

/** The four cases: why it can't be read, and the one thing this person can do about it. */
function noticeFor(repository: DisconnectedRepository, connections: RepositoryConnection[], isOwner: boolean, connect: StateViewAction): { message: string; action?: StateViewAction } {
  const account = repository.account_login ?? 'this GitHub account'
  const sameAccount = ownConnection(repository, connections)
  const otherAccount = sameAccount ? null : connections[0]
  // A workspace takes one account, so nothing can bring this one back while another is in use.
  if (otherAccount) return { message: `This history is read-only. This workspace now uses ${otherAccount.accountLogin}, so ${account} can’t be connected as well.` }
  if (!isOwner) return { message: `${goneBecause(repository, connections)}, so this history is read-only. Only the workspace owner can ${sameAccount ? 'change which repositories the App can access' : 'connect it again'}.` }
  if (sameAccount) return { message: 'This history is read-only. Give the GitHub App access to this repository again to bring it back.', action: { label: 'Manage on GitHub', href: sameAccount.manageUrl, newTab: true } }
  return { message: `This history is read-only. Connect ${account} again to bring the repository back.`, action: connect }
}
