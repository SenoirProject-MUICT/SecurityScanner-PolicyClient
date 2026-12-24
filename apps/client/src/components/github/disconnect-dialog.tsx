import { useRef } from 'react'
import { Link } from 'react-router'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { RepositoryConnection } from '@/libs/repositories'

type DisconnectDialogProps = {
  open: boolean
  connection: RepositoryConnection
  /** The other accounts this workspace keeps: while one is connected, this one cannot come back. */
  otherLogins: string[]
  isDisconnecting: boolean
  hasFailed: boolean
  onClose: () => void
  onConfirm: () => void
  finalFocus: () => HTMLElement | boolean
}

export function DisconnectDialog({ open, connection, otherLogins, isDisconnecting, hasFailed, onClose, onConfirm, finalFocus }: DisconnectDialogProps) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const login = connection.accountLogin
  const linked = connection.repositories.filter((repository) => repository.isLinked).length
  const openReviews = connection.openReviewCount ?? 0
  const oneWay = otherLogins.length > 0

  return <AlertDialog open={open} onOpenChange={(next) => { if (!next && !isDisconnecting) onClose() }}>
    <AlertDialogContent initialFocus={cancelRef} finalFocus={finalFocus} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto data-[size=default]:max-w-[500px] data-[size=default]:sm:max-w-[500px]">
      <AlertDialogHeader className="place-items-start text-left">
        <AlertDialogTitle className="[overflow-wrap:anywhere]">Disconnect {login}?</AlertDialogTitle>
        <AlertDialogDescription className="text-left">
          Zentra stops reading {linked === 0 ? 'this account' : `its ${linked} ${linked === 1 ? 'repository' : 'repositories'}`}. Nothing changes on GitHub. The app stays installed there until you remove it.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <dl className="gh-outcome">
        <dt>Stays</dt>
        <dd>Scans, reviews, decisions and their history. You can read them but not change them. Scanner settings, your policies and collected training samples are kept too.</dd>
        <dt>Goes</dt>
        <dd>Zentra’s copies of pull requests and their diffs.{!oneWay && ' Open ones are imported again if you reconnect.'}</dd>
        <dt>Keeps working</dt>
        <dd>Scanner API keys, until you revoke them in <Link to={withWorkspaceId('/api-keys', workspaceId)}>API keys</Link>.</dd>
        {openReviews > 0 && <>
          <dt>On hold</dt>
          <dd>{openReviews === 1 ? '1 open review. Nobody can decide it' : `${openReviews} open reviews. Nobody can decide them`} while {login} is disconnected.</dd>
        </>}
      </dl>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
        {oneWay
          ? <><strong className="text-foreground">You can’t undo this while {otherLogins.join(' or ')} is connected.</strong> A workspace now uses one GitHub account.</>
          : `Connect ${login} again at any time and its repositories come back with this history.`}
      </p>
      {hasFailed && <p role="alert" className="text-sm text-[var(--danger-text)] [overflow-wrap:anywhere]">Couldn’t disconnect. {login} is still connected. Try again.</p>}
      <AlertDialogFooter>
        <AlertDialogCancel ref={cancelRef} className="max-sm:h-11" disabled={isDisconnecting}>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="destructive" focusableWhenDisabled className="max-sm:h-11 aria-disabled:opacity-50" disabled={isDisconnecting} onClick={onConfirm}>{isDisconnecting ? 'Disconnecting…' : 'Disconnect'}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
