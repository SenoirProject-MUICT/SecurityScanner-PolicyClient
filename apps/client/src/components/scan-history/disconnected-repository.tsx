import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
  const { t } = useTranslation('reviews')
  const { role } = useWorkspaceRole()
  const { startConnect, isConnecting } = useConnectGithub()
  const notice = connections
    ? noticeFor(repository, connections, canConnectGitHub(role), t, { label: t('repositories.connect'), busy: isConnecting, disabled: isConnecting, onClick: () => void startConnect() })
    : { message: t('scanHistory.disconnected.readOnlyUnknown'), action: { label: t('repositories.tryAgain'), onClick: onRetry } }
  const left = repository.disconnected_reason === 'repository_removed' ? t('scanHistory.disconnected.removedFromApp') : t('scanHistory.disconnected.disconnected')

  return <div className="w-full">
    <PageHeading title={<span className="[overflow-wrap:anywhere]">{repository.name}</span>}
      description={<span className="flex flex-wrap items-center gap-x-1.5">{repository.account_login && <><span>{repository.account_login}</span><span aria-hidden="true">·</span></>}<span>{left} {onDate(repository.disconnected_at)}</span></span>}
      actions={isWorkspaceOwner(role) ? <DeleteHistory repository={repository} /> : undefined} />
    {role && <div className="mb-4"><StateNotice message={notice.message} action={notice.action} className="max-sm:[&_.state-notice-action]:min-h-11" /></div>}
    <ScanHistory key={repository.id} repositoryId={repository.id} onHold emptyDescription={t('scanHistory.disconnected.empty')} />
  </div>
}

/** The four cases: why it can't be read, and the one thing this person can do about it. */
function noticeFor(repository: DisconnectedRepository, connections: RepositoryConnection[], isOwner: boolean, t: TFunction<'reviews'>, connect: StateViewAction): { message: string; action?: StateViewAction } {
  const account = repository.account_login ?? t('scanHistory.disconnected.thisAccount')
  const sameAccount = ownConnection(repository, connections)
  const otherAccount = sameAccount ? null : connections[0]
  // A workspace takes one account, so nothing can bring this one back while another is in use.
  if (otherAccount) return { message: t('scanHistory.disconnected.otherAccount', { current: otherAccount.accountLogin, account }) }
  if (!isOwner) return { message: t(sameAccount ? 'scanHistory.disconnected.ownerOnlyManage' : 'scanHistory.disconnected.ownerOnlyConnect', { because: goneBecause(repository, connections) }) }
  if (sameAccount) return { message: t('scanHistory.disconnected.sameAccount'), action: { label: t('scanHistory.disconnected.manageGithub'), href: sameAccount.manageUrl, newTab: true } }
  return { message: t('scanHistory.disconnected.connectAgain', { account }), action: connect }
}
