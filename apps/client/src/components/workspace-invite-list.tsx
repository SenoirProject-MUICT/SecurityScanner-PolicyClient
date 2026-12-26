import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertCircle, MailPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { WorkspaceInvite } from '@/libs/workspaces'
import { useWorkspaceInvites } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { formatRelative } from '@/libs/repositories/format'
import { Avatar } from '@/components/ui/avatar'
import './workspace-invite-list.css'
import { displayWorkspaceName } from '@/libs/workspaces'

type Props = { className?: string }

/**
 * The signed-in account's pending invitations. Shared by the first-run setup screen and the
 * workspace picker, and deliberately independent of either: failing to load invitations never
 * keeps someone from creating or joining a workspace.
 */
export function WorkspaceInviteList({ className = '' }: Props) {
  const navigate = useNavigate()
  const { invites, isLoading, error, refetch, refresh, acceptInvite, declineInvite, isAccepting, isDeclining, pendingInviteId } = useWorkspaceInvites()
  const [actionError, setActionError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const [confirmInvite, setConfirmInvite] = useState<WorkspaceInvite | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  // A click can land before React disables the button; this guard is synchronous.
  const actionRef = useRef(false)
  const busy = isAccepting || isDeclining

  async function accept(invite: WorkspaceInvite) {
    if (actionRef.current) return
    actionRef.current = true
    setActionError('')
    setAnnouncement('')
    try {
      await acceptInvite(invite.inviteId, (workspaceId) => navigate(withWorkspaceId('/', workspaceId), { replace: true }))
      setAnnouncement(`Invitation to ${displayWorkspaceName(invite.workspaceName)} accepted`)
      toast.success('Invitation accepted', { description: `You now have access to ${displayWorkspaceName(invite.workspaceName)}.` })
    } catch (cause) {
      const detail = message(cause)
      setActionError(detail)
      setAnnouncement(detail)
      toast.error('Could not accept invitation', { description: detail })
      // The invitation or the membership changed underneath this list; show what is true now.
      void refresh()
    } finally {
      actionRef.current = false
    }
  }

  async function decline(invite: WorkspaceInvite) {
    if (actionRef.current) return
    actionRef.current = true
    setActionError('')
    setAnnouncement('')
    try {
      await declineInvite(invite.inviteId)
      setAnnouncement(`Invitation to ${displayWorkspaceName(invite.workspaceName)} declined`)
      toast.success('Invitation declined', { description: `${displayWorkspaceName(invite.workspaceName)} can invite you again later.` })
    } catch (cause) {
      const detail = message(cause)
      setActionError(detail)
      setAnnouncement(detail)
      toast.error('Could not decline invitation', { description: detail })
      void refresh()
    } finally {
      actionRef.current = false
    }
  }

  function askToDecline(invite: WorkspaceInvite) {
    setConfirmInvite(invite)
    setConfirmOpen(true)
  }

  async function confirmDecline() {
    if (!confirmInvite) return
    const invite = confirmInvite
    setConfirmOpen(false)
    await decline(invite)
  }

  const show = isLoading || Boolean(error) || Boolean(actionError) || invites.length > 0
  return <>
    <p className="sr-only" role="status" aria-live="polite">{announcement || (isLoading && !invites.length ? 'Loading invitations' : '')}</p>
    {show && <section className={`workspace-invites${className ? ` ${className}` : ''}`} aria-label="Pending invitations" aria-busy={isLoading && !invites.length}>
      <div className="workspace-invites-heading"><MailPlus aria-hidden="true" /><h2>Pending invitations</h2>{!isLoading && invites.length > 0 && <span className="workspace-invites-count" aria-hidden="true">{invites.length}</span>}</div>
      {error && <Alert variant="destructive" className="workspace-invites-alert"><AlertCircle aria-hidden="true" /><AlertDescription>Couldn’t load invitations. You can still create or join a workspace. <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></AlertDescription></Alert>}
      {!error && actionError && <Alert variant="destructive" className="workspace-invites-alert"><AlertCircle aria-hidden="true" /><AlertDescription><span>{actionError}</span> <Button variant="outline" size="sm" onClick={() => setActionError('')}>Dismiss</Button></AlertDescription></Alert>}
      {isLoading && !invites.length
        ? <div className="workspace-invite-list" aria-hidden="true">{[0, 1].map((row) => <div className="workspace-invite is-loading" key={row}><Skeleton className="workspace-invite-tile" /><div className="workspace-invite-copy"><Skeleton className="workspace-invite-title-line" /><Skeleton className="workspace-invite-meta-line" /></div></div>)}</div>
        : invites.length > 0 && <ul className="workspace-invite-list">
          {invites.map((invite) => <li className="workspace-invite" key={invite.inviteId}>
            <Avatar name={displayWorkspaceName(invite.workspaceName)} src={invite.workspaceBannerIconUrl || invite.workspaceBannerUrl} shape="workspace" size={40} className="workspace-invite-tile" />
            <div className="workspace-invite-copy">
              <strong className="workspace-invite-workspace">{displayWorkspaceName(invite.workspaceName)}</strong>
              <p className="workspace-invite-meta">
                {invite.invitedBy
                  ? <>Invited by {invite.invitedBy} <span className="workspace-invite-dot" aria-hidden="true">·</span> <time dateTime={invite.invitedAt} title={absoluteDate(invite.invitedAt)}>{formatRelative(invite.invitedAt)}</time></>
                  : <time dateTime={invite.invitedAt} title={absoluteDate(invite.invitedAt)}>Invited {formatRelative(invite.invitedAt)}</time>}
              </p>
            </div>
            <div className="workspace-invite-actions">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => askToDecline(invite)} aria-label={`Decline invitation to ${displayWorkspaceName(invite.workspaceName)}`}>{isDeclining && pendingInviteId === invite.inviteId ? 'Declining…' : 'Decline'}</Button>
              <Button className="primary-action" size="sm" disabled={busy} onClick={() => void accept(invite)} aria-label={`Accept invitation to ${displayWorkspaceName(invite.workspaceName)}`}>{isAccepting && pendingInviteId === invite.inviteId ? 'Accepting…' : 'Accept'}</Button>
            </div>
          </li>)}
        </ul>}
    </section>}
    <AlertDialog open={confirmOpen} onOpenChange={(open) => { if (!open && !busy) setConfirmOpen(false) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Decline this invitation?</AlertDialogTitle>
          <AlertDialogDescription>{confirmInvite ? `You will leave the invitation to ${confirmInvite.workspaceName}. You will need a new invitation from an admin to join this workspace later.` : ''}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep invitation</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={(event) => { event.preventDefault(); void confirmDecline() }}>{busy ? 'Declining…' : 'Decline invitation'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function absoluteDate(timestamp: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(timestamp))
}

function message(cause: unknown) { return cause instanceof Error ? cause.message : 'Something went wrong. Try again.' }
