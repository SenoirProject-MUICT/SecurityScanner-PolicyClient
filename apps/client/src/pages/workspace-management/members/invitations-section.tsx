import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { Check, Ellipsis, Link2, Mail, Trash2 } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { StatusBadgeWithTip } from '@/components/settings/feature-status-row'
import { InviteListEmailNotice } from '@/components/workspace/invite-status-rows'
import { usePlatformRole } from '@/libs/platform/hooks'
import {
  inviteCreateErrorMessage,
  inviteDayLabel,
  inviteEmailFailureBadge,
  inviteEmailFailureCopy,
  inviteShortDate,
  isInviteExpired,
  isOpenInvite,
  isPlainHttpInviteEnvironment,
} from '@/libs/workspaces/email-invites'
import type { EmailInvite, InviteEmailAvailability, IssuedEmailInvite } from '@/libs/workspaces/types'

type InvitationsSectionProps = {
  invites: EmailInvite[]
  nextCursor: string | null
  inviteEmail: InviteEmailAvailability
  isLoading: boolean
  busy: boolean
  loadMore: (cursor: string) => Promise<{ items: EmailInvite[]; nextCursor: string | null }>
  rotateInvite: (inviteId: string, delivery: 'email' | 'copy', expectedGeneration: number) => Promise<IssuedEmailInvite>
  cancelInvite: (inviteId: string) => Promise<void>
  refetch: () => Promise<unknown>
  onShowIssued: (kind: 'rotated' | 'failed', issued: IssuedEmailInvite, trigger: HTMLElement | null) => void
  onEmailUnavailable: () => void
  fallbackFocusRef: React.RefObject<HTMLButtonElement | null>
}

export function InvitationsSection({
  invites,
  nextCursor,
  inviteEmail,
  isLoading,
  busy,
  loadMore,
  rotateInvite,
  cancelInvite,
  refetch,
  onShowIssued,
  onEmailUnavailable,
  fallbackFocusRef,
}: InvitationsSectionProps) {
  const { isPlatformOwner } = usePlatformRole()
  const [searchParams, setSearchParams] = useSearchParams()
  const plainHttp = isPlainHttpInviteEnvironment()
  const emailAvailable = !plainHttp && inviteEmail.state === 'available'

  const [extraItems, setExtraItems] = useState<EmailInvite[]>([])
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined)
  const [loadingMore, setLoadingMore] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [confirmRotate, setConfirmRotate] = useState<EmailInvite | null>(null)
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState<EmailInvite | null>(null)
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)
  const [workingId, setWorkingId] = useState('')
  const returnFocusRef = useRef<HTMLElement | null>(null)

  const seenIds = new Set(invites.map((item) => item.id))
  const combined = [...invites, ...extraItems.filter((item) => !seenIds.has(item.id))].filter(isOpenInvite)
  const activeCursor = extraCursor === undefined ? nextCursor : extraCursor

  function openEmailSettings() {
    const next = new URLSearchParams(searchParams)
    next.set('settings', 'admin-email')
    setSearchParams(next)
  }

  async function handleLoadMore() {
    if (!activeCursor || loadingMore) return
    setLoadingMore(true)
    setErrorMessage('')
    try {
      const page = await loadMore(activeCursor)
      setExtraItems((current) => [...current, ...page.items])
      setExtraCursor(page.nextCursor)
    } catch (cause) {
      setErrorMessage(inviteCreateErrorMessage(cause))
    } finally {
      setLoadingMore(false)
    }
  }

  async function performRotate(invite: EmailInvite, delivery: 'email' | 'copy', trigger: HTMLElement | null) {
    setErrorMessage('')
    setStatusMessage('')
    setWorkingId(invite.id)
    try {
      const issued = await rotateInvite(invite.id, delivery, invite.generation)
      setExtraItems([])
      setExtraCursor(undefined)
      if (delivery === 'copy') {
        onShowIssued('rotated', issued, trigger)
      } else if (issued.invite.delivery.state === 'failed') {
        onShowIssued('failed', issued, trigger)
      } else {
        setStatusMessage(`A new email is on its way to ${invite.email}. The old link no longer works.`)
      }
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (code === 'generation_conflict') {
        setExtraItems([])
        setExtraCursor(undefined)
        await refetch()
        setErrorMessage('This invitation has changed. Look again.')
        return
      }
      if (delivery === 'email' && code === 'email_unavailable') {
        onEmailUnavailable()
        setErrorMessage('Email isn’t available right now. Use “Copy new link” instead.')
        return
      }
      setErrorMessage(inviteCreateErrorMessage(cause))
    } finally {
      setWorkingId('')
    }
  }

  function requestCopyNewLink(invite: EmailInvite, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger
    // Expired invitations skip the confirmation question.
    if (isInviteExpired(invite)) {
      void performRotate(invite, 'copy', trigger)
      return
    }
    setConfirmRotate(invite)
    setConfirmRotateOpen(true)
  }

  async function confirmMakeNewLink() {
    if (!confirmRotate) return
    const invite = confirmRotate
    setConfirmRotateOpen(false)
    await performRotate(invite, 'copy', returnFocusRef.current)
  }

  function requestCancel(invite: EmailInvite, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger
    setConfirmCancel(invite)
    setConfirmCancelOpen(true)
  }

  async function confirmCancelInvite() {
    if (!confirmCancel) return
    const invite = confirmCancel
    setErrorMessage('')
    setStatusMessage('')
    setWorkingId(invite.id)
    try {
      await cancelInvite(invite.id)
      setExtraItems((current) => current.filter((item) => item.id !== invite.id))
      setConfirmCancelOpen(false)
      returnFocusRef.current = fallbackFocusRef.current
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (code === 'generation_conflict' || code === 'invite_finished' || code === 'invite_not_found') {
        setExtraItems([])
        setExtraCursor(undefined)
        await refetch()
        setConfirmCancelOpen(false)
        setErrorMessage('This invitation has changed. Look again.')
        return
      }
      setErrorMessage(inviteCreateErrorMessage(cause))
    } finally {
      setWorkingId('')
    }
  }

  return (
    <>
      {!emailAvailable && (
        <InviteListEmailNotice
          mode={plainHttp ? 'https_required' : 'off'}
          isPlatformOwner={isPlatformOwner}
          onOpenEmailSettings={openEmailSettings}
        />
      )}

      {statusMessage && (
        <p className="invite-inline-status" role="status">
          <Check aria-hidden="true" strokeWidth={2} />
          <span>{statusMessage}</span>
        </p>
      )}

      {errorMessage && (
        <p className="invite-inline-error" role="alert">
          {errorMessage}
        </p>
      )}

      {isLoading ? (
        <LoadingStatus className="team-list" label="Loading invitations">
          {[0, 1].map((item) => (
            <div className="invite-row" key={item}>
              <div className="invite-identity">
                <Skeleton className="h-3.5 w-48 max-w-full" />
                <Skeleton className="h-3 w-36 max-w-full" />
              </div>
            </div>
          ))}
        </LoadingStatus>
      ) : combined.length === 0 ? (
        <p className="invite-empty-line">No open invitations yet. Use “Invite people” to share a personal link.</p>
      ) : (
        <>
          <ul className="team-list invite-list" aria-label="Invitations">
            {combined.map((invite) => (
              <InviteRow
                key={invite.id}
                invite={invite}
                emailAvailable={emailAvailable}
                busy={busy || workingId === invite.id}
                onCopyNewLink={(trigger) => requestCopyNewLink(invite, trigger)}
                onSendNewEmail={(trigger) => void performRotate(invite, 'email', trigger)}
                onCancel={(trigger) => requestCancel(invite, trigger)}
              />
            ))}
          </ul>
          {activeCursor && (
            <div className="invite-load-more">
              <Button type="button" variant="outline" size="sm" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                {loadingMore ? 'Loading…' : 'Show more'}
              </Button>
            </div>
          )}
        </>
      )}

      <AlertDialog open={confirmRotateOpen} onOpenChange={(open) => { if (!open && !busy) setConfirmRotateOpen(false) }}>
        <AlertDialogContent finalFocus={() => returnFocusRef.current ?? true}>
          <AlertDialogHeader>
            <AlertDialogTitle>Make a new link?</AlertDialogTitle>
            <AlertDialogDescription>
              Zentra can’t show the old link again. The new link works for 7 days, and the old one, also in the email, stops working right away.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep the old link</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); void confirmMakeNewLink() }}>
              {busy ? 'Making link…' : 'Make new link'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmCancelOpen} onOpenChange={(open) => { if (!open && !busy) setConfirmCancelOpen(false) }}>
        <AlertDialogContent finalFocus={() => returnFocusRef.current ?? true}>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this invitation?</AlertDialogTitle>
            <AlertDialogDescription>
              The link for {confirmCancel?.email} stops working right away. You can invite them again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep invitation</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} onClick={(event) => { event.preventDefault(); void confirmCancelInvite() }}>
              {busy ? 'Cancelling…' : 'Cancel invitation'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function InviteRow({
  invite,
  emailAvailable,
  busy,
  onCopyNewLink,
  onSendNewEmail,
  onCancel,
}: {
  invite: EmailInvite
  emailAvailable: boolean
  busy: boolean
  onCopyNewLink: (trigger: HTMLElement | null) => void
  onSendNewEmail: (trigger: HTMLElement | null) => void
  onCancel: (trigger: HTMLElement | null) => void
}) {
  const copyRef = useRef<HTMLButtonElement>(null)
  const sendRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const expired = isInviteExpired(invite)
  const failed = invite.delivery.state === 'failed'
  const sending = invite.delivery.state === 'queued' || invite.delivery.state === 'sending'
  const submitted = invite.delivery.state === 'submitted'
  const primaryIsSendEmail = emailAvailable && expired
  const failureCopy = failed
    ? inviteEmailFailureCopy(invite.delivery.service, invite.delivery.failureCode, invite.email)
    : null

  return (
    <li className={`invite-row${expired ? ' is-expired' : ''}`}>
      <div className="invite-identity">
        <strong className="invite-email">{invite.email}</strong>
        <div className="invite-meta">
          {expired ? (
            <span>Expired {inviteShortDate(invite.expiresAt)}</span>
          ) : sending ? (
            <span>Sending… · Works until {inviteShortDate(invite.expiresAt)}</span>
          ) : submitted ? (
            <span>Emailed {inviteDayLabel(invite.delivery.updatedAt || invite.createdAt)} · Works until {inviteShortDate(invite.expiresAt)}</span>
          ) : failed ? (
            <span>Works until {inviteShortDate(invite.expiresAt)}</span>
          ) : (
            <span>Made {inviteDayLabel(invite.createdAt)} · Works until {inviteShortDate(invite.expiresAt)}</span>
          )}
          {failed && failureCopy && (
            <>
              <span aria-hidden="true"> · </span>
              <StatusBadgeWithTip
                featureName={invite.email}
                status="cant-send"
                statusLabel={inviteEmailFailureBadge(invite.delivery.service)}
                tip={failureCopy.rowTip}
              />
            </>
          )}
        </div>
      </div>

      <div className="invite-actions">
        {primaryIsSendEmail ? (
          <Button
            ref={sendRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onSendNewEmail(sendRef.current)}
          >
            Send a new email
          </Button>
        ) : (
          <Button
            ref={copyRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onCopyNewLink(copyRef.current)}
          >
            Copy new link
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                ref={menuRef}
                variant="ghost"
                size="icon-sm"
                className="team-menu"
                aria-label={`Actions for ${invite.email}`}
              />
            }
          >
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {emailAvailable && !expired && (
              <>
                <DropdownMenuItem disabled={busy} onClick={() => onSendNewEmail(menuRef.current)}>
                  <Mail /> Send a new email
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {emailAvailable && expired && (
              <>
                <DropdownMenuItem disabled={busy} onClick={() => onCopyNewLink(menuRef.current)}>
                  <Link2 /> Copy new link
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem className="team-menu-danger" disabled={busy} onClick={() => onCancel(menuRef.current)}>
              <Trash2 /> Cancel invitation…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}
