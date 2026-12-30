import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { Check, Ellipsis, Link2, Mail, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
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
import type { EmailInvite, InviteEmailAvailability, IssuedEmailInvite, WorkspaceMember } from '@/libs/workspaces/types'

const AUTO_LOAD_LIMIT = 5
const SENDING_POLL_MS = 10_000
const SENDING_POLL_MAX = 12

type InvitationsSectionProps = {
  invites: EmailInvite[]
  retainedInvites: EmailInvite[]
  legacyInvites: WorkspaceMember[]
  nextCursor: string | null
  inviteEmail: InviteEmailAvailability
  isLoading: boolean
  busy: boolean
  loadMore: (cursor: string) => Promise<{ items: EmailInvite[]; nextCursor: string | null }>
  rotateInvite: (inviteId: string, delivery: 'email' | 'copy', expectedGeneration: number) => Promise<IssuedEmailInvite>
  cancelInvite: (inviteId: string) => Promise<void>
  cancelLegacyInvite: (memberId: string) => Promise<void>
  onForgetRetained: (inviteId: string) => void
  refetch: () => Promise<unknown>
  onShowIssued: (kind: 'rotated' | 'failed', issued: IssuedEmailInvite, trigger: HTMLElement | null) => void
  onEmailUnavailable: () => void
  fallbackFocusRef: React.RefObject<HTMLButtonElement | null>
}

export function InvitationsSection({
  invites,
  retainedInvites,
  legacyInvites,
  nextCursor,
  inviteEmail,
  isLoading,
  busy,
  loadMore,
  rotateInvite,
  cancelInvite,
  cancelLegacyInvite,
  onForgetRetained,
  refetch,
  onShowIssued,
  onEmailUnavailable,
  fallbackFocusRef,
}: InvitationsSectionProps) {
  const { t } = useTranslation('settings')
  const { isPlatformOwner } = usePlatformRole()
  const [searchParams, setSearchParams] = useSearchParams()
  const plainHttp = isPlainHttpInviteEnvironment()
  const emailAvailable = !plainHttp && inviteEmail.state === 'available'

  const [extraItems, setExtraItems] = useState<EmailInvite[]>([])
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined)
  const [loadingMore, setLoadingMore] = useState(false)
  const [autoLoadCount, setAutoLoadCount] = useState(0)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [confirmRotate, setConfirmRotate] = useState<EmailInvite | null>(null)
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState<EmailInvite | null>(null)
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)
  const [confirmLegacy, setConfirmLegacy] = useState<WorkspaceMember | null>(null)
  const [confirmLegacyOpen, setConfirmLegacyOpen] = useState(false)
  const [workingId, setWorkingId] = useState('')
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const autoLoadingRef = useRef(false)

  // Fresh server items win over retained/extra copies so status updates show immediately.
  const seenIds = new Set<string>()
  const mergedAll: EmailInvite[] = []
  for (const item of [...invites, ...extraItems, ...retainedInvites]) {
    if (seenIds.has(item.id)) continue
    seenIds.add(item.id)
    mergedAll.push(item)
  }
  const combined = mergedAll.filter(isOpenInvite)
  const activeCursor = extraCursor === undefined ? nextCursor : extraCursor
  const hasSending = combined.some((item) => item.delivery.state === 'queued' || item.delivery.state === 'sending')

  // If the newest page holds only finished invitations, fetch older pages automatically (bounded).
  useEffect(() => {
    if (isLoading || loadingMore || autoLoadingRef.current) return
    if (combined.length > 0 || legacyInvites.length > 0 || !activeCursor) return
    if (autoLoadCount >= AUTO_LOAD_LIMIT) return
    let cancelled = false
    autoLoadingRef.current = true
    loadMore(activeCursor)
      .then((page) => {
        if (cancelled) return
        setExtraItems((current) => [...current, ...page.items])
        setExtraCursor(page.nextCursor)
        setAutoLoadCount((count) => count + 1)
      })
      .catch((cause) => {
        if (cancelled) return
        setAutoLoadCount(AUTO_LOAD_LIMIT)
        setErrorMessage(inviteCreateErrorMessage(cause))
      })
      .finally(() => {
        autoLoadingRef.current = false
      })
    return () => { cancelled = true }
  }, [isLoading, loadingMore, combined.length, legacyInvites.length, activeCursor, autoLoadCount, loadMore])

  // Poll gently while any invitation email is still queued or sending.
  useEffect(() => {
    if (!hasSending) return
    let ticks = 0
    const timer = window.setInterval(() => {
      ticks += 1
      void refetch()
      if (ticks >= SENDING_POLL_MAX) window.clearInterval(timer)
    }, SENDING_POLL_MS)
    return () => window.clearInterval(timer)
  }, [hasSending, refetch])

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
      setExtraItems((current) => current.map((item) => (item.id === issued.invite.id ? issued.invite : item)))
      onForgetRetained(issued.invite.id)
      if (delivery === 'copy') {
        onShowIssued('rotated', issued, trigger)
      } else if (issued.invite.delivery.state === 'failed') {
        onShowIssued('failed', issued, trigger)
      } else {
        setStatusMessage(t('workspace.invitations.newEmailOnWay', { email: invite.email }))
      }
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (code === 'generation_conflict') {
        setExtraItems([])
        setExtraCursor(undefined)
        setAutoLoadCount(0)
        await refetch()
        setErrorMessage(t('workspace.invitations.changed'))
        return
      }
      if (delivery === 'email' && code === 'email_unavailable') {
        onEmailUnavailable()
        setErrorMessage(t('workspace.invitations.emailUnavailable'))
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
      onForgetRetained(invite.id)
      setConfirmCancelOpen(false)
      returnFocusRef.current = fallbackFocusRef.current
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (code === 'generation_conflict' || code === 'invite_finished' || code === 'invite_not_found') {
        setExtraItems([])
        setExtraCursor(undefined)
        setAutoLoadCount(0)
        await refetch()
        setConfirmCancelOpen(false)
        setErrorMessage(t('workspace.invitations.changed'))
        return
      }
      setErrorMessage(inviteCreateErrorMessage(cause))
    } finally {
      setWorkingId('')
    }
  }

  function requestCancelLegacy(member: WorkspaceMember, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger
    setConfirmLegacy(member)
    setConfirmLegacyOpen(true)
  }

  async function confirmCancelLegacyInvite() {
    if (!confirmLegacy) return
    const member = confirmLegacy
    setErrorMessage('')
    setStatusMessage('')
    setWorkingId(member.id)
    try {
      await cancelLegacyInvite(member.id)
      setConfirmLegacyOpen(false)
      returnFocusRef.current = fallbackFocusRef.current
    } catch (cause) {
      setErrorMessage(inviteCreateErrorMessage(cause))
    } finally {
      setWorkingId('')
    }
  }

  const totalVisible = combined.length + legacyInvites.length
  const showEmpty = !isLoading && totalVisible === 0 && !activeCursor

  const showLoading = useLoadingIndicator(isLoading)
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

      {isLoading || showLoading ? (
        <LoadingStatus visible={showLoading} className="team-list" label={t('workspace.invitations.loading')}>
          {[0, 1].map((item) => (
            <div className="invite-row" key={item}>
              <div className="invite-identity">
                <Skeleton className="h-3.5 w-48 max-w-full" />
                <Skeleton className="h-3 w-36 max-w-full" />
              </div>
            </div>
          ))}
        </LoadingStatus>
      ) : showEmpty ? (
        <p className="invite-empty-line">{t('workspace.invitations.empty')}</p>
      ) : (
        <>
          {totalVisible > 0 && (
            <ul className="team-list invite-list" aria-label={t('workspace.invitations.listLabel')}>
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
              {legacyInvites.map((member) => (
                <LegacyInviteRow
                  key={member.id}
                  member={member}
                  busy={busy || workingId === member.id}
                  onCancel={(trigger) => requestCancelLegacy(member, trigger)}
                />
              ))}
            </ul>
          )}
          {activeCursor && (
            <div className="invite-load-more">
              <Button type="button" variant="outline" size="sm" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                {loadingMore ? t('workspace.invitations.loadingMore') : t('workspace.invitations.showMore')}
              </Button>
            </div>
          )}
        </>
      )}

      <Dialog open={confirmRotateOpen} onOpenChange={(open) => { if (!open && !busy) setConfirmRotateOpen(false) }}>
        <DialogContent className="invite-dialog" finalFocus={() => returnFocusRef.current ?? true}>
          <DialogHeader>
            <DialogTitle>{t('workspace.invitations.rotateTitle')}</DialogTitle>
            <DialogDescription>
              {t('workspace.invitations.rotateDescription')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmRotateOpen(false)}>{t('workspace.invitations.keepOld')}</Button>
            <Button type="button" className="primary-action" disabled={busy} onClick={() => { void confirmMakeNewLink() }}>
              {busy ? t('workspace.invitations.making') : t('workspace.invitations.makeNew')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmCancelOpen} onOpenChange={(open) => { if (!open && !busy) setConfirmCancelOpen(false) }}>
        <DialogContent className="invite-dialog" finalFocus={() => returnFocusRef.current ?? true}>
          <DialogHeader>
            <DialogTitle>{t('workspace.invitations.cancelTitle')}</DialogTitle>
            <DialogDescription>
              {t('workspace.invitations.cancelDescription', { email: confirmCancel?.email ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmCancelOpen(false)}>{t('workspace.invitations.keepInvitation')}</Button>
            <Button type="button" className="invite-danger-confirm" disabled={busy} onClick={() => { void confirmCancelInvite() }}>
              {busy ? t('workspace.invitations.cancelling') : t('workspace.invitations.cancelInvitation')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmLegacyOpen} onOpenChange={(open) => { if (!open && !busy) setConfirmLegacyOpen(false) }}>
        <DialogContent className="invite-dialog" finalFocus={() => returnFocusRef.current ?? true}>
          <DialogHeader>
            <DialogTitle>{t('workspace.invitations.cancelTitle')}</DialogTitle>
            <DialogDescription>
              {t('workspace.invitations.legacyDescription', { email: confirmLegacy?.email ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmLegacyOpen(false)}>{t('workspace.invitations.keepInvitation')}</Button>
            <Button type="button" className="invite-danger-confirm" disabled={busy} onClick={() => { void confirmCancelLegacyInvite() }}>
              {busy ? t('workspace.invitations.cancelling') : t('workspace.invitations.cancelInvitation')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function LegacyInviteRow({
  member,
  busy,
  onCancel,
}: {
  member: WorkspaceMember
  busy: boolean
  onCancel: (trigger: HTMLElement | null) => void
}) {
  const { t } = useTranslation('settings')
  const buttonRef = useRef<HTMLButtonElement>(null)
  return (
    <li className="invite-row is-expired">
      <div className="invite-identity">
        <strong className="invite-email">{member.email}</strong>
        <div className="invite-meta">
          <span>{t('workspace.invitations.legacyMeta')}</span>
        </div>
      </div>
      <div className="invite-actions">
        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => onCancel(buttonRef.current)}
        >
          {t('workspace.invitations.cancelInvitation')}
        </Button>
      </div>
    </li>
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
  const { t } = useTranslation('settings')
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
            <span>{t('workspace.invitations.expired', { date: inviteShortDate(invite.expiresAt) })}</span>
          ) : sending ? (
            <span>{t('workspace.invitations.sending', { date: inviteShortDate(invite.expiresAt) })}</span>
          ) : submitted ? (
            <span>{t('workspace.invitations.emailed', { when: inviteDayLabel(invite.delivery.updatedAt || invite.createdAt), until: inviteShortDate(invite.expiresAt) })}</span>
          ) : failed ? (
            <span>{t('workspace.invitations.worksUntil', { date: inviteShortDate(invite.expiresAt) })}</span>
          ) : (
            <span>{t('workspace.invitations.made', { when: inviteDayLabel(invite.createdAt), until: inviteShortDate(invite.expiresAt) })}</span>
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
            {t('workspace.invitations.sendNewEmail')}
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
            {t('workspace.invitations.copyNewLink')}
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
                aria-label={t('workspace.invitations.actionsFor', { email: invite.email })}
              />
            }
          >
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {emailAvailable && !expired && (
              <>
                <DropdownMenuItem disabled={busy} onClick={() => onSendNewEmail(menuRef.current)}>
                  <Mail /> {t('workspace.invitations.sendNewEmail')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {emailAvailable && expired && (
              <>
                <DropdownMenuItem disabled={busy} onClick={() => onCopyNewLink(menuRef.current)}>
                  <Link2 /> {t('workspace.invitations.copyNewLink')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem className="team-menu-danger" disabled={busy} onClick={() => onCancel(menuRef.current)}>
              <Trash2 /> {t('workspace.invitations.cancelInvitationMenu')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}
