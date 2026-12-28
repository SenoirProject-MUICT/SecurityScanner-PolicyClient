import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { Mail } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { EmailProviderLogo } from '@/components/settings-overlay/sections/admin/email-logos'
import '@/components/settings-overlay/sections/admin/admin-email.css'
import { BRAND } from '@/constants/brand'
import { usePlatformRole } from '@/libs/platform/hooks'
import type { EmailProvider } from '@/libs/platform/types'
import {
  inviteCreateErrorMessage,
  inviteEmailFailureCopy,
  inviteLongDate,
  isPlainHttpInviteEnvironment,
} from '@/libs/workspaces/email-invites'
import type { EmailInvite, EmailInviteServiceName, InviteEmailAvailability, IssuedEmailInvite } from '@/libs/workspaces/types'
import { InviteLinkField } from './invite-link-field'
import { InviteDialogStatusRows } from './invite-status-rows'
import './invite-dialog.css'

function serviceToProvider(service?: EmailInviteServiceName | null): EmailProvider | null {
  if (service === 'Brevo') return 'brevo'
  if (service === 'Resend') return 'resend'
  if (service === 'Amazon SES') return 'ses'
  return null
}

export type InviteDialogResult =
  | { kind: 'sent'; issued: IssuedEmailInvite }
  | { kind: 'link'; issued: IssuedEmailInvite }
  | { kind: 'rotated'; issued: IssuedEmailInvite }
  | { kind: 'failed'; issued: IssuedEmailInvite }

type InviteDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceName: string
  busy: boolean
  inviteEmail: InviteEmailAvailability
  createInvite: (email: string, delivery: 'email' | 'copy') => Promise<IssuedEmailInvite>
  rotateInvite?: (inviteId: string, delivery: 'email' | 'copy', expectedGeneration: number) => Promise<IssuedEmailInvite>
  initialResult?: InviteDialogResult | null
  onClearInitialResult?: () => void
  onEmailUnavailable?: () => void
  returnFocus?: () => HTMLElement | boolean | null
}

function isEmailAvailable(inviteEmail: InviteEmailAvailability, plainHttp: boolean) {
  return !plainHttp && inviteEmail.state === 'available'
}

export function InviteDialog({
  open,
  onOpenChange,
  workspaceName,
  busy,
  inviteEmail,
  createInvite,
  rotateInvite,
  initialResult = null,
  onClearInitialResult,
  onEmailUnavailable,
  returnFocus,
}: InviteDialogProps) {
  const bodyKey = `${open ? 'open' : 'closed'}-${initialResult?.kind ?? 'form'}-${initialResult?.issued.invite.id ?? ''}-${initialResult?.issued.invite.generation ?? 0}`

  function handleOpenChange(next: boolean) {
    if (busy) return
    if (!next) onClearInitialResult?.()
    onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="invite-dialog" finalFocus={returnFocus}>
        {open && (
          <InviteDialogBody
            key={bodyKey}
            workspaceName={workspaceName}
            busy={busy}
            inviteEmail={inviteEmail}
            createInvite={createInvite}
            rotateInvite={rotateInvite}
            initialResult={initialResult}
            onClearInitialResult={onClearInitialResult}
            onEmailUnavailable={onEmailUnavailable}
            onClose={() => handleOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function InviteDialogBody({
  workspaceName,
  busy,
  inviteEmail,
  createInvite,
  rotateInvite,
  initialResult,
  onClearInitialResult,
  onEmailUnavailable,
  onClose,
}: Omit<InviteDialogProps, 'open' | 'onOpenChange' | 'returnFocus'> & { onClose: () => void }) {
  const { isPlatformOwner } = usePlatformRole(true)
  const [searchParams, setSearchParams] = useSearchParams()
  const plainHttp = isPlainHttpInviteEnvironment()
  const [result, setResult] = useState<InviteDialogResult | null>(initialResult ?? null)
  const [forcedCopy, setForcedCopy] = useState(false)

  const emailReady = !forcedCopy && isEmailAvailable(inviteEmail, plainHttp)

  function openEmailSettings() {
    onClose()
    const next = new URLSearchParams(searchParams)
    next.set('settings', 'admin-email')
    setSearchParams(next)
  }

  function close() {
    if (busy) return
    setResult(null)
    onClose()
  }

  function resetToForm() {
    setResult(null)
    onClearInitialResult?.()
  }

  if (result) {
    return (
      <InviteResultView
        result={result}
        plainHttp={plainHttp}
        busy={busy}
        isPlatformOwner={isPlatformOwner}
        onDone={close}
        onInviteAnother={resetToForm}
        onTryEmailAgain={rotateInvite ? async (invite: EmailInvite) => {
          const issued = await rotateInvite(invite.id, 'email', invite.generation)
          if (issued.invite.delivery.state === 'failed') {
            setResult({ kind: 'failed', issued })
          } else {
            setResult({ kind: 'sent', issued })
          }
        } : undefined}
        onEmailUnavailable={() => {
          setForcedCopy(true)
          onEmailUnavailable?.()
          setResult((current) => current ? { kind: 'link', issued: current.issued } : null)
        }}
      />
    )
  }

  return (
    <InviteForm
      workspaceName={workspaceName}
      busy={busy}
      emailReady={emailReady}
      plainHttp={plainHttp}
      isPlatformOwner={isPlatformOwner}
      forcedCopyNotice={forcedCopy}
      createInvite={createInvite}
      onOpenEmailSettings={openEmailSettings}
      onIssued={(issued, usedEmail) => {
        if (!usedEmail) setResult({ kind: 'link', issued })
        else if (issued.invite.delivery.state === 'failed') setResult({ kind: 'failed', issued })
        else setResult({ kind: 'sent', issued })
      }}
      onEmailUnavailable={() => {
        setForcedCopy(true)
        onEmailUnavailable?.()
      }}
      close={close}
    />
  )
}

function InviteForm({
  workspaceName,
  busy,
  emailReady,
  plainHttp,
  isPlatformOwner,
  forcedCopyNotice,
  createInvite,
  onOpenEmailSettings,
  onIssued,
  onEmailUnavailable,
  close,
}: {
  workspaceName: string
  busy: boolean
  emailReady: boolean
  plainHttp: boolean
  isPlatformOwner: boolean
  forcedCopyNotice: boolean
  createInvite: InviteDialogProps['createInvite']
  onOpenEmailSettings: () => void
  onIssued: (issued: IssuedEmailInvite, usedEmail: boolean) => void
  onEmailUnavailable: () => void
  close: () => void
}) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const trimmed = email.trim()
    if (!trimmed || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(trimmed)) {
      setError('Enter a valid email address.')
      inputRef.current?.focus()
      return
    }
    const delivery: 'email' | 'copy' = emailReady ? 'email' : 'copy'
    try {
      const issued = await createInvite(trimmed, delivery)
      onIssued(issued, delivery === 'email')
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (delivery === 'email' && code === 'email_unavailable') {
        onEmailUnavailable()
        setError('Email was turned off. Click “Create invite link” to share a link instead.')
        return
      }
      setError(inviteCreateErrorMessage(cause))
      inputRef.current?.focus()
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Invite a member</DialogTitle>
        <DialogDescription>They join {workspaceName} as a Reviewer. You can change their role later.</DialogDescription>
      </DialogHeader>
      <form className="team-invite-form" onSubmit={(event) => void submit(event)} noValidate>
        <FieldGroup>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="team-invite-email">Email address</FieldLabel>
            <Input
              ref={inputRef}
              id="team-invite-email"
              type="email"
              autoComplete="email"
              autoFocus
              required
              maxLength={254}
              placeholder="name@company.com"
              value={email}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'team-invite-error team-invite-desc' : 'team-invite-desc'}
              onChange={(event) => { setEmail(event.target.value); setError('') }}
            />
            {error && <FieldError id="team-invite-error" role="alert">{error}</FieldError>}
            <FieldDescription id="team-invite-desc">
              The person doesn’t need a {BRAND.name} account yet. Only this address can use the invitation.
            </FieldDescription>
          </Field>
        </FieldGroup>

        {!emailReady && (
          <InviteDialogStatusRows
            mode={plainHttp ? 'https_required' : 'off'}
            isPlatformOwner={isPlatformOwner && !forcedCopyNotice}
            onOpenEmailSettings={onOpenEmailSettings}
          />
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
          <Button type="submit" className="primary-action" disabled={busy || !email.trim()}>
            {busy
              ? (emailReady ? 'Sending…' : 'Creating…')
              : (emailReady ? 'Send invitation' : 'Create invite link')}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}

function InviteResultView({
  result,
  plainHttp,
  busy,
  isPlatformOwner,
  onDone,
  onInviteAnother,
  onTryEmailAgain,
  onEmailUnavailable,
}: {
  result: InviteDialogResult
  plainHttp: boolean
  busy: boolean
  isPlatformOwner: boolean
  onDone: () => void
  onInviteAnother: () => void
  onTryEmailAgain?: (invite: EmailInvite) => Promise<void>
  onEmailUnavailable: () => void
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [retryError, setRetryError] = useState('')
  const { invite, inviteUrl } = result.issued
  const expiresLabel = inviteLongDate(invite.expiresAt)

  useEffect(() => {
    headingRef.current?.focus()
  }, [result.kind, invite.id, invite.generation])

  async function tryEmailAgain() {
    if (!onTryEmailAgain) return
    setRetryError('')
    try {
      await onTryEmailAgain(invite)
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (code === 'email_unavailable') {
        onEmailUnavailable()
        return
      }
      setRetryError(inviteCreateErrorMessage(cause))
    }
  }

  let title = `Send this link to ${invite.email}`
  let description = `${BRAND.name} can’t send email yet, so send it yourself.`
  let note = `Works once, until ${expiresLabel}. You see this link only now.`
  let failureCopy: ReturnType<typeof inviteEmailFailureCopy> | null = null

  if (result.kind === 'sent') {
    title = 'Invitation on its way'
    description = `${BRAND.name} is sending an email to ${invite.email}. You can also share the link yourself.`
  } else if (result.kind === 'rotated') {
    title = `Send this link to ${invite.email}`
    description = plainHttp
      ? `The old link no longer works. ${BRAND.name} can’t send email over http, so copy it and send it yourself. The link isn’t encrypted: use a network you trust.`
      : `The old link no longer works. ${BRAND.name} didn’t send this one, so copy it and send it yourself.`
  } else if (result.kind === 'failed') {
    failureCopy = inviteEmailFailureCopy(invite.delivery.service, invite.delivery.failureCode, invite.email)
    title = failureCopy.heading
    description = `${invite.email} got no email. Send this link yourself.`
    note = `Works once, until ${expiresLabel}. You see this link only now. “Try email again” makes a new one.`
  } else if (plainHttp) {
    description = `${BRAND.name} can’t send email over http, so send it yourself. The link isn’t encrypted: use a network you trust.`
  }

  const failureProvider = result.kind === 'failed' ? serviceToProvider(invite.delivery.service) : null

  return (
    <>
      <DialogHeader>
        <DialogTitle ref={headingRef} tabIndex={-1} className={`invite-result-heading${result.kind === 'failed' ? ' has-logo' : ''}`}>
          {result.kind === 'failed' && (
            failureProvider
              ? <EmailProviderLogo provider={failureProvider} size={22} />
              : <Mail className="invite-title-mail-icon" size={20} strokeWidth={1.75} aria-hidden="true" />
          )}
          <span>{title}</span>
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>

      <div className="invite-result-body">
        {result.kind === 'failed' && failureCopy && (
          <InviteDialogStatusRows
            mode="failing"
            isPlatformOwner={isPlatformOwner}
            failureTip={failureCopy.dialogTip}
          />
        )}

        <InviteLinkField url={inviteUrl} plainHttp={plainHttp} />

        {retryError && <p className="invite-result-error" role="alert">{retryError}</p>}

        <p className="invite-result-note">{note}</p>
      </div>

      <DialogFooter>
        {result.kind === 'failed' && onTryEmailAgain && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void tryEmailAgain()}>
            {busy ? 'Sending…' : 'Try email again'}
          </Button>
        )}
        {(result.kind === 'sent' || result.kind === 'link') && (
          <Button type="button" variant="outline" disabled={busy} onClick={onInviteAnother}>
            Invite another person
          </Button>
        )}
        <Button type="button" className="primary-action" disabled={busy} onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    </>
  )
}
