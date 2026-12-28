import { useEffect, useRef, useState } from 'react'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useNavigate, useLocation } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { StateView } from '@/components/state-view/state-view'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'
import { LockedIllustration } from '@/components/illustrations/locked-illustration'
import { LostPageIllustration } from '@/components/illustrations/lost-page-illustration'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import { signInRateLimitMessage } from '@/libs/auth/rate-limit'
import { acceptEmailInvite, displayWorkspaceName, inspectEmailInvite, type InspectedEmailInvite } from '@/libs/workspaces'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import {
  clearInviteHashFromUrl,
  clearPendingInviteToken,
  formatMaskedEmail,
  isMaskedEmailMismatch,
  readInviteTokenFromHash,
  readPendingInviteToken,
  savePendingInviteToken,
} from '@/libs/workspaces/email-invites'
import './invite.css'

const signInSchema = z.object({
  email: z.email('Enter a valid email address.'),
  password: z.string().min(1, 'Enter your password.'),
})
type SignInValues = z.infer<typeof signInSchema>

type InspectState =
  | { kind: 'loading' }
  | { kind: 'valid'; info: InspectedEmailInvite; token: string }
  | { kind: 'invalid' }
  | { kind: 'error'; message: string }

function captureInviteToken(): string | null {
  const fromHash = readInviteTokenFromHash(window.location.hash)
  if (fromHash) {
    savePendingInviteToken(fromHash)
    clearInviteHashFromUrl()
    return fromHash
  }
  if (window.location.hash) {
    // Remove malformed fragments so nothing broken stays in the address bar.
    clearInviteHashFromUrl()
    clearPendingInviteToken()
    return null
  }
  return readPendingInviteToken()
}

export function InvitePage() {
  const location = useLocation()
  const [hashVersion, setHashVersion] = useState(0)

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash) setHashVersion((version) => version + 1)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  // Remount whenever React Router navigates or a new fragment arrives in the same tab.
  return <InvitePageInner key={`${location.key}:${hashVersion}`} />
}

function InvitePageInner() {
  const { user, isLoading: authLoading } = useAuth()
  const { signIn, signOut, isPending: authBusy } = useAuthMutations()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const [token] = useState<string | null>(() => captureInviteToken())
  const [inspectState, setInspectState] = useState<InspectState>(() => (token ? { kind: 'loading' } : { kind: 'invalid' }))
  const [accepting, setAccepting] = useState(false)
  const [mismatchFromServer, setMismatchFromServer] = useState(false)
  const [disabledError, setDisabledError] = useState('')
  const [acceptError, setAcceptError] = useState('')
  const [retryCount, setRetryCount] = useState(0)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    inspectEmailInvite(token)
      .then((info) => {
        if (cancelled) return
        setInspectState({ kind: 'valid', info, token })
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        const status = cause && typeof cause === 'object' && 'status' in cause ? (cause as { status?: number }).status : undefined
        const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
        if (status === 404 || status === 422 || code === 'invite_unavailable' || code === 'validation_error') {
          clearPendingInviteToken()
          setInspectState({ kind: 'invalid' })
          return
        }
        setInspectState({
          kind: 'error',
          message: cause instanceof Error && cause.message ? cause.message : 'Couldn’t check this invitation. Try again.',
        })
      })
    return () => { cancelled = true }
  }, [token, retryCount])

  const viewKey = inspectState.kind === 'valid'
    ? (!user ? 'signed-out' : disabledError ? 'disabled' : (mismatchFromServer || isMaskedEmailMismatch(user.email, inspectState.info.maskedEmail)) ? 'mismatch' : 'ready')
    : inspectState.kind

  useEffect(() => {
    if (authLoading || viewKey === 'loading' || viewKey === 'signed-out') return
    headingRef.current?.focus()
  }, [authLoading, viewKey])

  async function handleAccept() {
    if (inspectState.kind !== 'valid' || accepting) return
    setAccepting(true)
    setAcceptError('')
    try {
      const joined = await acceptEmailInvite(inspectState.token)
      clearPendingInviteToken()
      if (user) {
        await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user.id) })
      }
      navigate(`/${joined.workspaceId}`, { replace: true })
    } catch (cause) {
      const status = cause && typeof cause === 'object' && 'status' in cause ? (cause as { status?: number }).status : undefined
      const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as { code?: string }).code : undefined
      if (code === 'invite_account_mismatch') {
        setMismatchFromServer(true)
        return
      }
      if (code === 'membership_disabled') {
        clearPendingInviteToken()
        setDisabledError('Your access to this workspace was turned off. Ask the workspace owner.')
        return
      }
      if (status === 404 || status === 422 || code === 'invite_unavailable' || code === 'validation_error') {
        clearPendingInviteToken()
        setInspectState({ kind: 'invalid' })
        return
      }
      setAcceptError(cause instanceof Error && cause.message ? cause.message : 'Could not accept invitation. Try again.')
    } finally {
      setAccepting(false)
    }
  }

  async function handleSignOutAndContinue() {
    setMismatchFromServer(false)
    setAcceptError('')
    setDisabledError('')
    // Keep the pending invite token in sessionStorage so screen 3.3 renders immediately after sign-out.
    await signOut({ keepInviteToken: true })
  }

  function handleDismissToHome() {
    clearPendingInviteToken()
    navigate('/', { replace: true })
  }

  if (authLoading || inspectState.kind === 'loading') {
    return (
      <AuthSplitLayout>
        <LoadingStatus className="invite-page-skeleton" label="Checking invitation">
          <Skeleton className="h-7 w-56 max-w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-10 w-full mt-2" />
        </LoadingStatus>
      </AuthSplitLayout>
    )
  }

  if (inspectState.kind === 'error') {
    return (
      <AuthSplitLayout>
        <div className="invite-state">
          <StateView
            kind="error"
            title="Couldn’t check this link"
            description={inspectState.message}
            headingRef={headingRef}
            action={{ label: 'Try again', onClick: () => { setInspectState({ kind: 'loading' }); setRetryCount((count) => count + 1) } }}
            secondaryAction={{ label: 'Go home', href: '/', onClick: clearPendingInviteToken }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (inspectState.kind === 'invalid') {
    return (
      <AuthSplitLayout>
        <div className="invite-state">
          <StateView
            kind="not-found"
            illustration={<LostPageIllustration />}
            title="This invite link doesn’t work"
            description="Each link works once, for 7 days, and stops when a newer one is made. If you already joined, sign in. If not, ask the person who invited you for a new link."
            headingRef={headingRef}
            action={{ label: 'Sign in', onClick: () => navigate('/login') }}
            secondaryAction={{ label: 'I have a join code', href: '/' }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  const { info } = inspectState
  const workspaceName = displayWorkspaceName(info.workspaceName)
  const inviterName = info.inviterName || 'Workspace owner'
  const maskedEmail = formatMaskedEmail(info.maskedEmail)

  if (!user) {
    return (
      <AuthSplitLayout>
        <InviteSignInForm
          workspaceName={workspaceName}
          inviterName={inviterName}
          maskedEmail={maskedEmail}
          signIn={signIn}
          onCreateAccount={() => navigate('/login?mode=create', { state: { from: '/invite' } })}
        />
      </AuthSplitLayout>
    )
  }

  if (disabledError) {
    return (
      <AuthSplitLayout>
        <div className="invite-state">
          <StateView
            kind="no-access"
            illustration={<LockedIllustration />}
            title="Access turned off"
            description={disabledError}
            headingRef={headingRef}
            action={{ label: 'Go home', onClick: handleDismissToHome }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  const isWrongAccount = mismatchFromServer || isMaskedEmailMismatch(user.email, info.maskedEmail)
  if (isWrongAccount) {
    return (
      <AuthSplitLayout>
        <div className="invite-state is-danger">
          <StateView
            kind="no-access"
            illustration={<LockedIllustration />}
            title="This invitation is for another address"
            description={`It’s for ${maskedEmail}, but you’re signed in as ${user.email}. Sign out, then sign in or create an account with that address.`}
            headingRef={headingRef}
            action={{ label: authBusy ? 'Signing out…' : 'Sign out and continue', busy: authBusy, onClick: () => void handleSignOutAndContinue() }}
            secondaryAction={{ label: 'Stay signed in', onClick: handleDismissToHome }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  return (
    <AuthSplitLayout>
      <div className="invite-state">
        {acceptError && <div role="alert" className="login-alert invite-state-alert">{acceptError}</div>}
        <StateView
          kind="done"
          illustration={<WaitingIllustration />}
          title={`Join ${workspaceName}?`}
          description={`${inviterName} invited you. You’re signed in as ${user.email}. You’ll join as a Reviewer: you can read its policies and pull requests but not change them.`}
          headingRef={headingRef}
          action={{ label: accepting ? 'Accepting…' : 'Accept invitation', busy: accepting, onClick: () => void handleAccept() }}
          secondaryAction={{ label: 'Not now', disabled: accepting, onClick: handleDismissToHome }}
        />
      </div>
    </AuthSplitLayout>
  )
}

function InviteSignInForm({
  workspaceName,
  inviterName,
  maskedEmail,
  signIn,
  onCreateAccount,
}: {
  workspaceName: string
  inviterName: string
  maskedEmail: string
  signIn: (email: string, password: string) => Promise<unknown>
  onCreateAccount: () => void
}) {
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const form = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '' },
  })
  const { errors, isSubmitting } = useFormState({ control: form.control })

  async function submit(values: SignInValues) {
    setError('')
    setMessage('')
    try {
      await signIn(values.email, values.password)
    } catch (cause) {
      const limited = signInRateLimitMessage(cause)
      const raw = cause instanceof Error ? cause.message : 'Could not sign in. Please try again.'
      setError(limited ?? (raw === 'Invalid login credentials' ? 'That email and password don’t match. Check them and try again.' : raw))
    }
  }

  return (
    <>
      <div className="login-welcome">
        <h2>Sign in to join {workspaceName}</h2>
        <p>{inviterName} invited you. Use your account for {maskedEmail}. You’ll see the invitation next.</p>
      </div>
      {error && <div role="alert" className="login-alert">{error}</div>}
      {message && <div role="status" className="login-success">{message}</div>}
      <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
        <Field className="login-field" data-invalid={Boolean(errors.email) || undefined}>
          <FieldLabel htmlFor="invite-login-email">Email address</FieldLabel>
          <Input
            id="invite-login-email"
            {...form.register('email')}
            type="email"
            autoComplete="email"
            autoFocus
            placeholder="you@company.com"
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'invite-login-email-error' : undefined}
          />
          {errors.email && <FieldError id="invite-login-email-error">{errors.email.message}</FieldError>}
        </Field>
        <Field className="login-field" data-invalid={Boolean(errors.password) || undefined}>
          <FieldLabel htmlFor="invite-login-password">Password</FieldLabel>
          <Input
            id="invite-login-password"
            {...form.register('password')}
            type="password"
            autoComplete="current-password"
            placeholder="Your password"
            aria-invalid={Boolean(errors.password)}
            aria-describedby={errors.password ? 'invite-login-password-error' : undefined}
          />
          {errors.password && <FieldError id="invite-login-password-error">{errors.password.message}</FieldError>}
        </Field>
        <button
          type="button"
          className="forgot-link"
          onClick={() => setMessage('Password recovery is not available yet. Contact your workspace administrator.')}
        >
          Forgot password?
        </button>
        <Button type="submit" className="login-submit" disabled={isSubmitting}>
          {isSubmitting ? 'One moment…' : 'Sign in'}
          <ArrowRight size={15} />
        </Button>
      </form>
      <div className="login-switch">
        No account yet? <button type="button" onClick={onCreateAccount}>Create one</button>
      </div>
    </>
  )
}
