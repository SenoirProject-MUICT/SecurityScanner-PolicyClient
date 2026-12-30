import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AlertCircle, MailPlus, Search, UsersRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceMembers, useWorkspaces } from '@/libs/workspaces/hooks'
import type { AssignableRole, EmailInvite, WorkspaceMember } from '@/libs/workspaces'
import { isOpenInvite } from '@/libs/workspaces/email-invites'
import { InviteDialog, type InviteDialogResult } from '@/components/workspace/invite-dialog'
import { SettingsSection } from '@/components/settings/settings-section'
import { SettingsPageHeader } from '../settings-page-header'
import { sectionDescriptionText, sectionTitleText } from '../sections'
import { InvitationsSection } from './invitations-section'
import { JoinCodes } from './join-codes'
import { MemberRow } from './member-row'
import './members.css'
import { displayWorkspaceName } from '@/libs/workspaces'

type Confirmation = { action: 'remove' | 'demote' | 'deactivate'; member: WorkspaceMember }

type MembersSectionProps = { inviteOpen: boolean; onInviteOpenChange: (open: boolean) => void }

export function MembersSection(props: MembersSectionProps) {
  const { selectedWorkspaceId } = useWorkspaces()
  // A workspace switch remounts the view, so no filter, dialog or error carries over.
  return <MembersView key={selectedWorkspaceId} {...props} />
}

function MembersView({ inviteOpen, onInviteOpenChange: setInviteOpen }: MembersSectionProps) {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const { workspaces, selectedWorkspaceId, error: workspaceError } = useWorkspaces()
  const {
    members,
    canManage,
    emailInvites,
    emailInvitesNextCursor,
    inviteEmail,
    isLoading,
    isMutating,
    error,
    refetch,
    loadMoreEmailInvites,
    createEmailInvite,
    rotateEmailInvite,
    cancelEmailInvite,
    changeRole,
    changeStatus,
    remove,
  } = useWorkspaceMembers()
  const [filter, setFilter] = useState('')
  const [actionError, setActionError] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  // The confirmation stays rendered while it closes, so its text must outlive the state that opens it.
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [dialogResult, setDialogResult] = useState<InviteDialogResult | null>(null)
  const [retainedInvites, setRetainedInvites] = useState<EmailInvite[]>([])
  const inviteButtonRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const dialogReturnFocusRef = useRef<HTMLElement | null>(null)

  const selectedName = workspaces.find((workspace) => workspace.id === selectedWorkspaceId)?.name
  const workspaceName = selectedName ? displayWorkspaceName(selectedName) : t('workspace.members.workspaceFallback')
  // Invited people live in their own Invitations section, never in the People list.
  const peopleMembers = members.filter((member) => member.status !== 'invited')
  const openEmailInvites = emailInvites.filter(isOpenInvite)
  const openEmailSet = new Set(openEmailInvites.map((invite) => invite.email.toLowerCase()))
  const legacyInvites = members.filter((member) => member.status === 'invited' && !openEmailSet.has(member.email.toLowerCase()))
  const activeCount = peopleMembers.filter((member) => member.status === 'active').length
  const openInviteCount = openEmailInvites.length + legacyInvites.length
  const query = filter.trim().toLowerCase()
  const shown = query ? peopleMembers.filter((member) => `${member.name} ${member.email}`.toLowerCase().includes(query)) : peopleMembers

  const isSelf = (member: WorkspaceMember) => member.userId === user?.id
  const clearDialogResult = useCallback(() => { setDialogResult(null) }, [])
  const forgetRetained = useCallback((inviteId: string) => {
    setRetainedInvites((current) => current.filter((item) => item.id !== inviteId))
  }, [])
  const handleCreateEmailInvite = useCallback(async (email: string, delivery: 'email' | 'copy') => {
    // Keep current page rows visible so adding a new invitation never pushes the last loaded row out of view.
    setRetainedInvites((current) => {
      const seen = new Set(current.map((item) => item.id))
      return [...current, ...emailInvites.filter((item) => !seen.has(item.id))]
    })
    return createEmailInvite(email, delivery)
  }, [createEmailInvite, emailInvites])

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

  const setRole = (member: WorkspaceMember, role: AssignableRole) => run(() => changeRole(member.id, role), t('workspace.members.roleUpdated'), t('workspace.members.roleFailed'))
  const setStatus = (member: WorkspaceMember, status: 'active' | 'disabled') => run(() => changeStatus(member.id, status), status === 'active' ? t('workspace.members.reactivated') : t('workspace.members.deactivated'), t('workspace.members.statusFailed'))

  function ask(action: Confirmation['action'], member: WorkspaceMember, returnFocus: HTMLElement | null) {
    returnFocusRef.current = returnFocus
    setConfirmation({ action, member })
    setConfirmOpen(true)
  }

  async function confirm() {
    if (!confirmation) return
    const { action, member } = confirmation
    if (action === 'demote') await setRole(member, 'reviewer')
    else if (action === 'deactivate') await setStatus(member, 'disabled')
    else {
      const removed = await run(() => remove(member.id), t('workspace.members.removed'), t('workspace.members.removeFailed'))
      // The row that opened the dialog is gone, so focus moves to a control that is still there.
      if (removed) returnFocusRef.current = inviteButtonRef.current
      else return
    }
    setConfirmOpen(false)
  }

  const copy = confirmation && confirmationCopy(confirmation, isSelf(confirmation.member), workspaceName, t)

  const people = `${t(activeCount === 1 ? 'workspace.members.peopleOne' : 'workspace.members.peopleMany', { count: activeCount })}${openInviteCount ? t('workspace.members.invited', { count: openInviteCount }) : ''}`
  const showLoading = useLoadingIndicator(isLoading)
  return <div className="members-section">
    <SettingsPageHeader
      title={sectionTitleText('members', t)}
      description={sectionDescriptionText('members', t)}
      meta={<span aria-live="polite">{isLoading ? '' : people}</span>}
      actions={canManage && <Button size="page" ref={inviteButtonRef} className="primary-action team-invite-button" onClick={() => { dialogReturnFocusRef.current = inviteButtonRef.current; setDialogResult(null); setInviteOpen(true) }}><MailPlus data-icon="inline-start" />{t('workspace.members.invitePeople')}</Button>}
    />

    {error && <Alert variant="destructive" className="team-alert"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    {workspaceError && <Alert variant="destructive" className="team-alert"><AlertCircle /><AlertDescription>{workspaceError}</AlertDescription></Alert>}
    {actionError && <Alert variant="destructive" className="team-alert"><AlertCircle /><AlertDescription>{actionError}</AlertDescription></Alert>}

    <SettingsSection id="people" title={t('workspace.members.peopleTitle')} description={t('workspace.members.peopleDescription')} headingTabIndex={-1}>
    <div className="team-tools">
      <div className="team-filter">
        <Search aria-hidden="true" />
        <input type="search" aria-label={t('workspace.members.filterLabel')} placeholder={t('workspace.members.filterPlaceholder')} value={filter} onChange={(event) => setFilter(event.target.value)} />
        {filter && <button type="button" aria-label={t('workspace.members.clearFilter')} onClick={() => setFilter('')}><X aria-hidden="true" /></button>}
      </div>
    </div>

    {isLoading || showLoading
      ? <LoadingStatus visible={showLoading} className="team-list" label={t('workspace.members.loading')}>{[0, 1, 2].map((item) => <div className="team-row" key={item}><Skeleton className="team-avatar" /><div className="team-identity"><Skeleton className="h-3 w-36" /><Skeleton className="h-3 w-52 max-w-full" /></div></div>)}</LoadingStatus>
      : shown.length
        ? <ul className="team-list" aria-label={t('workspace.members.listLabel')}>{shown.map((member) => <MemberRow
            key={member.id}
            member={member}
            isSelf={isSelf(member)}
            canManage={canManage}
            busy={isMutating}
            onRoleChange={(role, trigger) => { if (isSelf(member) && role === 'reviewer') ask('demote', member, trigger); else void setRole(member, role) }}
            onReactivate={() => void setStatus(member, 'active')}
            onDeactivate={(trigger) => { if (isSelf(member)) ask('deactivate', member, trigger); else void setStatus(member, 'disabled') }}
            onRemove={(trigger) => ask('remove', member, trigger)}
          />)}</ul>
        : <div className="team-empty">
            {query
              ? <><strong>{t('workspace.members.noMatch', { query: filter.trim() })}</strong><Button variant="outline" onClick={() => setFilter('')}>{t('workspace.members.clearFilter')}</Button></>
              : <><UsersRound aria-hidden="true" /><strong>{t('workspace.members.noMembers')}</strong><span>{t('workspace.members.noMembersBody')}</span>{canManage && <Button variant="outline" onClick={() => { dialogReturnFocusRef.current = inviteButtonRef.current; setDialogResult(null); setInviteOpen(true) }}>{t('workspace.members.inviteMember')}</Button>}</>}
          </div>}
    </SettingsSection>

    {canManage && <SettingsSection id="invitations" title={t('workspace.members.invitationsTitle')} description={t('workspace.members.invitationsDescription')} headingTabIndex={-1}>
      <InvitationsSection
        invites={emailInvites}
        retainedInvites={retainedInvites}
        legacyInvites={legacyInvites}
        nextCursor={emailInvitesNextCursor}
        inviteEmail={inviteEmail}
        isLoading={isLoading}
        busy={isMutating}
        loadMore={loadMoreEmailInvites}
        rotateInvite={rotateEmailInvite}
        cancelInvite={cancelEmailInvite}
        cancelLegacyInvite={remove}
        onForgetRetained={forgetRetained}
        refetch={refetch}
        fallbackFocusRef={inviteButtonRef}
        onEmailUnavailable={() => { void refetch() }}
        onShowIssued={(kind, issued, trigger) => {
          dialogReturnFocusRef.current = trigger ?? inviteButtonRef.current
          setDialogResult({ kind, issued })
          setInviteOpen(true)
        }}
      />
    </SettingsSection>}

    {canManage && <SettingsSection id="join-codes" title={t('workspace.members.joinCodesTitle')} description={t('workspace.members.joinCodesDescription')} headingTabIndex={-1}>
      <div className="members-join-codes"><JoinCodes /></div>
    </SettingsSection>}

    <InviteDialog
      open={inviteOpen}
      onOpenChange={setInviteOpen}
      workspaceName={workspaceName}
      busy={isMutating}
      inviteEmail={inviteEmail}
      createInvite={handleCreateEmailInvite}
      rotateInvite={rotateEmailInvite}
      initialResult={dialogResult}
      onClearInitialResult={clearDialogResult}
      onEmailUnavailable={() => { void refetch() }}
      returnFocus={() => dialogReturnFocusRef.current ?? inviteButtonRef.current ?? true}
    />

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

function confirmationCopy({ action, member }: Confirmation, self: boolean, workspaceName: string, t: TFunction<'settings'>) {
  if (action === 'demote') return { title: t('workspace.members.demoteTitle'), description: t('workspace.members.demoteDescription'), cancel: t('workspace.members.cancel'), confirm: t('workspace.members.demoteConfirm'), busy: t('workspace.members.updating') }
  if (action === 'deactivate') return { title: t('workspace.members.deactivateTitle'), description: t('workspace.members.deactivateDescription', { workspace: workspaceName }), cancel: t('workspace.members.cancel'), confirm: t('workspace.members.deactivateConfirm'), busy: t('workspace.members.deactivating') }
  return {
    title: self ? t('workspace.members.removeSelfTitle') : t('workspace.members.removeOtherTitle'),
    description: self
      ? t('workspace.members.removeSelfDescription', { workspace: workspaceName })
      : t('workspace.members.removeOtherDescription', { email: member.email, workspace: workspaceName }),
    warning: self ? t('workspace.members.removeSelfWarning') : t('workspace.members.removeOtherWarning'),
    cancel: t('workspace.members.cancel'),
    confirm: t('workspace.members.removeConfirm'),
    busy: t('workspace.members.removing'),
  }
}

function message(cause: unknown) { return cause instanceof Error ? cause.message : 'Please try again.' }
