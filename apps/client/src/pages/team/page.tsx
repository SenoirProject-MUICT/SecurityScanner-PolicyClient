import { useRef, useState } from 'react'
import { AlertCircle, MailPlus, Search, UsersRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceMembers, useWorkspaces } from '@/libs/workspaces/hooks'
import type { WorkspaceMember, WorkspaceRole } from '@/libs/workspaces'
import { InviteDialog } from './invite-dialog'
import { JoinCodes } from './join-codes'
import { MemberRow } from './member-row'
import './team.css'

type Confirmation = { action: 'remove' | 'demote' | 'deactivate'; member: WorkspaceMember }

export function TeamPage() {
  const { selectedWorkspaceId } = useWorkspaces()
  // A workspace switch remounts the view, so no filter, dialog or error carries over.
  return <TeamView key={selectedWorkspaceId} />
}

function TeamView() {
  const { user } = useAuth()
  const { workspaces, selectedWorkspaceId, error: workspaceError } = useWorkspaces()
  const { members, canManage, isLoading, isMutating, error, invite, changeRole, changeStatus, remove } = useWorkspaceMembers()
  const [filter, setFilter] = useState('')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [actionError, setActionError] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  // The confirmation stays rendered while it closes, so its text must outlive the state that opens it.
  const [confirmOpen, setConfirmOpen] = useState(false)
  const inviteButtonRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  const workspaceName = workspaces.find((workspace) => workspace.id === selectedWorkspaceId)?.name ?? 'this workspace'
  const activeCount = members.filter((member) => member.status === 'active').length
  const invitedCount = members.filter((member) => member.status === 'invited').length
  const activeAdminCount = members.filter((member) => member.status === 'active' && member.role === 'admin').length
  const query = filter.trim().toLowerCase()
  const shown = query ? members.filter((member) => `${member.name} ${member.email}`.toLowerCase().includes(query)) : members

  const isSelf = (member: WorkspaceMember) => member.userId === user?.id

  async function run(work: () => Promise<unknown>, done: string, failed: string) {
    setActionError('')
    try {
      await work()
      toast.success(done)
      return true
    } catch (cause) {
      const detail = message(cause)
      setActionError(detail)
      toast.error(failed, { description: detail })
      return false
    }
  }

  const setRole = (member: WorkspaceMember, role: WorkspaceRole) => run(() => changeRole(member.id, role), 'Member role updated', 'Could not update role')
  const setStatus = (member: WorkspaceMember, status: 'active' | 'disabled') => run(() => changeStatus(member.id, status), status === 'active' ? 'Member reactivated' : 'Member deactivated', 'Could not update member')

  function ask(action: Confirmation['action'], member: WorkspaceMember, returnFocus: HTMLElement | null) {
    returnFocusRef.current = returnFocus
    setConfirmation({ action, member })
    setConfirmOpen(true)
  }

  async function confirm() {
    if (!confirmation) return
    const { action, member } = confirmation
    if (action === 'demote') await setRole(member, 'member')
    else if (action === 'deactivate') await setStatus(member, 'disabled')
    else {
      const removed = await run(() => remove(member.id), member.status === 'invited' ? 'Invitation cancelled' : 'Member removed', member.status === 'invited' ? 'Could not cancel invitation' : 'Could not remove member')
      // The row that opened the dialog is gone, so focus moves to a control that is still there.
      if (removed) returnFocusRef.current = inviteButtonRef.current
      else return
    }
    setConfirmOpen(false)
  }

  const copy = confirmation && confirmationCopy(confirmation, isSelf(confirmation.member), workspaceName)

  return <div className="team-page">
    <div className="team-head">
      <h1>Team members</h1>
      {!isLoading && <span className="team-count">{members.length}</span>}
      <span className="team-summary" aria-live="polite">{isLoading ? '' : `${activeCount} active${invitedCount ? ` · ${invitedCount} invited` : ''}`}</span>
      {canManage && <Button ref={inviteButtonRef} className="primary-action team-invite-button" onClick={() => setInviteOpen(true)}><MailPlus data-icon="inline-start" /> <span>Invite<span className="team-invite-rest"> member</span></span></Button>}
    </div>

    {error && <Alert variant="destructive" className="team-alert"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    {workspaceError && <Alert variant="destructive" className="team-alert"><AlertCircle /><AlertDescription>{workspaceError}</AlertDescription></Alert>}
    {actionError && <Alert variant="destructive" className="team-alert"><AlertCircle /><AlertDescription>{actionError}</AlertDescription></Alert>}

    <div className="team-tools">
      <div className="team-filter">
        <Search aria-hidden="true" />
        <input type="search" aria-label="Filter members" placeholder="Filter members" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {filter && <button type="button" aria-label="Clear filter" onClick={() => setFilter('')}><X aria-hidden="true" /></button>}
      </div>
      {canManage && <JoinCodes />}
    </div>

    {isLoading
      ? <LoadingStatus className="team-list" label="Loading team members">{[0, 1, 2].map((item) => <div className="team-row" key={item}><Skeleton className="team-avatar" /><div className="team-identity"><Skeleton className="h-3 w-36" /><Skeleton className="h-3 w-52 max-w-full" /></div></div>)}</LoadingStatus>
      : shown.length
        ? <ul className="team-list" aria-label="Workspace members">{shown.map((member) => <MemberRow
            key={member.id}
            member={member}
            isSelf={isSelf(member)}
            isOnlyAdmin={member.role === 'admin' && member.status === 'active' && activeAdminCount === 1}
            canManage={canManage}
            busy={isMutating}
            onRoleChange={(role, trigger) => { if (isSelf(member) && role === 'member') ask('demote', member, trigger); else void setRole(member, role) }}
            onReactivate={() => void setStatus(member, 'active')}
            onDeactivate={(trigger) => { if (isSelf(member)) ask('deactivate', member, trigger); else void setStatus(member, 'disabled') }}
            onRemove={(trigger) => ask('remove', member, trigger)}
          />)}</ul>
        : <div className="team-empty">
            {query
              ? <><strong>No members match “{filter.trim()}”</strong><Button variant="outline" onClick={() => setFilter('')}>Clear filter</Button></>
              : <><UsersRound aria-hidden="true" /><strong>No members found</strong><span>Invite a teammate to start sharing this workspace.</span>{canManage && <Button variant="outline" onClick={() => setInviteOpen(true)}>Invite a member</Button>}</>}
          </div>}

    <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} workspaceName={workspaceName} busy={isMutating} invite={invite} />

    <AlertDialog open={confirmOpen} onOpenChange={(open) => { if (!open && !isMutating) setConfirmOpen(false) }}>
      <AlertDialogContent finalFocus={() => returnFocusRef.current ?? true}>
        <AlertDialogHeader><AlertDialogTitle>{copy?.title}</AlertDialogTitle><AlertDialogDescription>{copy?.description}</AlertDialogDescription></AlertDialogHeader>
        {copy?.warning && <Alert><AlertCircle /><AlertDescription>{copy.warning}</AlertDescription></Alert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isMutating}>{copy?.cancel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={isMutating} onClick={(event) => { event.preventDefault(); void confirm() }}>{isMutating ? copy?.busy : copy?.confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

function confirmationCopy({ action, member }: Confirmation, self: boolean, workspaceName: string) {
  if (action === 'demote') return { title: 'Make yourself a member?', description: 'You will no longer be able to invite people, manage members or change workspace settings. Another admin has to restore it.', cancel: 'Cancel', confirm: 'Become a member', busy: 'Updating…' }
  if (action === 'deactivate') return { title: 'Deactivate yourself?', description: `You will lose access to ${workspaceName}. Another admin has to reactivate you.`, cancel: 'Cancel', confirm: 'Deactivate myself', busy: 'Deactivating…' }
  if (member.status === 'invited') return { title: 'Cancel this invitation?', description: `${member.email} will no longer be able to join ${workspaceName} with it. You can invite them again later.`, cancel: 'Keep invitation', confirm: 'Cancel invitation', busy: 'Cancelling…' }
  return {
    title: self ? 'Remove yourself?' : 'Remove this member?',
    description: self ? `You will lose access to ${workspaceName}. Another admin has to invite you again.` : `${member.email} will lose access to ${workspaceName}. You can invite them again later.`,
    warning: self
      ? 'Removing yourself does not invalidate active join codes. Anyone with an active code can still join unless an admin revokes or rotates it.'
      : 'Removing a member does not invalidate active join codes. They can rejoin with an active code unless you revoke or rotate it. Deactivate the member instead to block rejoining.',
    cancel: 'Cancel',
    confirm: 'Remove member',
    busy: 'Removing…',
  }
}

function message(cause: unknown) { return cause instanceof Error ? cause.message : 'Please try again.' }
