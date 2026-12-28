import { CopyTextField } from '@/components/ui/copy-text-field'
import { isCompanyServer } from '@/libs/setup/install'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { formatDateTime, formatLongDate } from '@/libs/platform/format'
import {
  isForbiddenError,
  useCancelOwnerTransfer,
  useCreateOwnerTransfer,
  usePlatformOwner,
} from '@/libs/platform/hooks'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'
import '@/components/settings/settings-button.css'

export default function AdminOwnerSection() {
  const section = sectionById('admin-owner')
  const query = usePlatformOwner()
  const createMutation = useCreateOwnerTransfer()
  const cancelMutation = useCancelOwnerTransfer()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)

  const triggerRef = useRef<HTMLButtonElement>(null)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => {
    setPassword('')
  }, [])

  if (query.isError && isForbiddenError(query.error)) {
    return <AdminLostAccess />
  }

  function openTransferDialog() {
    setEmail('')
    setPassword('')
    setEmailError(null)
    setPasswordError(null)
    setFormError(null)
    setDialogOpen(true)
  }

  function closeTransferDialog() {
    if (createMutation.isPending) return
    setPassword('')
    setEmailError(null)
    setPasswordError(null)
    setFormError(null)
    setDialogOpen(false)
  }

  async function handleTransferSubmit(event: FormEvent) {
    event.preventDefault()
    if (createMutation.isPending) return

    const trimmedEmail = email.trim()
    setEmailError(null)
    setPasswordError(null)
    setFormError(null)

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setEmailError('Enter a valid email address.')
      emailInputRef.current?.focus()
      return
    }
    if (!password) {
      setPasswordError('Enter your password.')
      passwordInputRef.current?.focus()
      return
    }

    const secret = password
    let consumed = false
    const readPassword = () => {
      if (consumed) return ''
      consumed = true
      return secret
    }

    try {
      await createMutation.mutateAsync({ email: trimmedEmail, readPassword })
      setEmail('')
      setDialogOpen(false)
    } catch (error) {
      if (isForbiddenError(error)) {
        setDialogOpen(false)
        return
      }
      if (error instanceof ApiError) {
        if (error.status === HttpStatus.BadRequest) {
          setPasswordError('That password isn’t right.')
          passwordInputRef.current?.focus()
          return
        }
        if (error.status === HttpStatus.UnprocessableEntity) {
          const message = error.message.toLowerCase()
          if (message.includes('no zentra account')) {
            setEmailError('No Zentra account uses that email. They need to sign up first.')
          } else if (message.includes('another account') || message.includes('own')) {
            setEmailError('That’s your own email.')
          } else {
            setEmailError(error.message || 'Enter a valid email address.')
          }
          emailInputRef.current?.focus()
          return
        }
        if (error.status === HttpStatus.Conflict) {
          setFormError('A request is already waiting. Cancel it first.')
          return
        }
        if (error.status === HttpStatus.TooManyRequests) {
          const mins = error.retryAfterSeconds ? Math.max(1, Math.ceil(error.retryAfterSeconds / 60)) : 15
          setFormError(`Too many tries. Wait ${mins} ${mins === 1 ? 'minute' : 'minutes'}.`)
          return
        }
      }
      setFormError('Couldn’t send the request. Check your connection and try again.')
    } finally {
      setPassword('')
      createMutation.reset()
    }
  }

  async function handleCancelTransfer(transferId: string) {
    if (cancelMutation.isPending) return
    setCancelError(null)
    try {
      await cancelMutation.mutateAsync(transferId)
    } catch (error) {
      if (!isForbiddenError(error)) {
        setCancelError('Couldn’t cancel the request. Try again.')
      }
    }
  }

  const data = query.data
  const pending = data?.pendingTransfer ?? null

  return <>
    <SectionHeader section={section} />

    {query.isPending ? (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">Loading platform owner</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '36%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '58%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '48%' }} />
      </div>
    ) : query.isError || !data ? (
      <PlainState
        role="alert"
        title="Couldn’t load platform owner"
        body="Check your connection and try again."
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>}
      />
    ) : (
      <>
        <div className="adm-block">
          <SettingsRow rowId="platform-owner" label="Owner">
            <div className="adm-owner-id">
              <Avatar name={data.owner.name} size={32} />
              <span>
                <strong>{data.owner.name}</strong> (you)
                {data.owner.since && <small>Since {formatLongDate(data.owner.since)}</small>}
              </span>
            </div>
          </SettingsRow>
        </div>

        <SettingsSection id="adm-owner-role" headingLevel="h3" title="What the role covers" description="">
          <ul className="adm-plain-list">
            <li>Updating Zentra</li>
            <li>Connecting or replacing the GitHub App</li>
            <li>Rate limits, feature flags and maintenance mode</li>
            <li>Handing this role to someone else</li>
          </ul>
          <p className="adm-muted" style={{ marginTop: 10, maxWidth: '56ch' }}>
            It doesn’t open any workspace. Policies, repositories, pull requests and members stay with each workspace.
          </p>
        </SettingsSection>

        <SettingsSection
          id="adm-owner-transfer"
          headingLevel="h3"
          title="Transfer ownership"
          description={pending ? '' : 'The other person accepts before anything changes. You keep your workspaces.'}
        >
          <div id="settings-row-transfer-ownership" className="adm-act">
            {pending ? (
              <>
                <span className="adm-status is-warn">
                  <i aria-hidden="true" />
                  Waiting for {pending.toEmail} to accept
                </span>
                <p className="adm-act-lead">
                  Sent {formatDateTime(pending.createdAt)}. Expires {formatDateTime(pending.expiresAt)}. Nothing changes until they accept.
                </p>
                {cancelError && <p className="adm-field-error" role="alert">{cancelError}</p>}
                <div className="adm-act-btns">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cancelMutation.isPending}
                    onClick={() => void handleCancelTransfer(pending.id)}
                  >
                    {cancelMutation.isPending ? 'Cancelling…' : 'Cancel request'}
                  </Button>
                </div>
              </>
            ) : (
              <div className="adm-act-btns" style={{ marginTop: 0 }}>
                <Button ref={triggerRef} type="button" variant="outline" size="sm" onClick={openTransferDialog}>
                  Transfer ownership…
                </Button>
              </div>
            )}
          </div>
          {isCompanyServer ? <div className="grid gap-2">
            <p className="adm-muted-sm">Lost access to this account? Someone with access to the server can run:</p>
            <CopyTextField value="sudo zentra reset-owner" label="command" />
          </div> : <p className="adm-muted-sm">
            Lost access to this account? Someone with server access can run <code className="adm-code">pnpm reset-platform-owner</code>.
          </p>}
        </SettingsSection>
      </>
    )}

    <RecentChanges area="owner" />

    <Dialog open={dialogOpen} onOpenChange={(next) => { if (!next) closeTransferDialog() }}>
      <DialogContent
        layer="nested"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md"
        showCloseButton={!createMutation.isPending}
        initialFocus={emailInputRef}
        finalFocus={triggerRef}
      >
        <form onSubmit={handleTransferSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>Transfer platform ownership</DialogTitle>
            <DialogDescription>
              They get everything in Administration. When they accept, you lose it. Your workspaces don’t change.
            </DialogDescription>
          </DialogHeader>

          <div className="adm-dialog-field">
            <label htmlFor="adm-transfer-email">New owner’s email</label>
            <Input
              ref={emailInputRef}
              id="adm-transfer-email"
              type="email"
              autoComplete="off"
              spellCheck={false}
              value={email}
              disabled={createMutation.isPending}
              aria-invalid={emailError ? true : undefined}
              aria-describedby={emailError ? 'adm-transfer-email-error' : 'adm-transfer-email-help'}
              onChange={(event) => {
                setEmail(event.target.value)
                if (emailError) setEmailError(null)
                if (formError) setFormError(null)
              }}
            />
            {emailError
              ? <span id="adm-transfer-email-error" className="adm-field-error" role="alert">{emailError}</span>
              : <small id="adm-transfer-email-help">They need a Zentra account already.</small>}
          </div>

          <div className="adm-dialog-field">
            <label htmlFor="adm-transfer-password">Your password</label>
            <Input
              ref={passwordInputRef}
              id="adm-transfer-password"
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={createMutation.isPending}
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={passwordError ? 'adm-transfer-password-error' : 'adm-transfer-password-help'}
              onChange={(event) => {
                setPassword(event.target.value)
                if (passwordError) setPasswordError(null)
                if (formError) setFormError(null)
              }}
            />
            {passwordError
              ? <span id="adm-transfer-password-error" className="adm-field-error" role="alert">{passwordError}</span>
              : <small id="adm-transfer-password-help">To confirm it’s you.</small>}
          </div>

          {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

          <DialogFooter className="mt-5">
            <Button type="button" variant="outline" disabled={createMutation.isPending} onClick={closeTransferDialog}>
              Cancel
            </Button>
            <Button
              type="submit"
              className="settings-button settings-button-primary"
              disabled={createMutation.isPending}
            >
              {createMutation.isPending ? 'Sending…' : 'Send request'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>
}
