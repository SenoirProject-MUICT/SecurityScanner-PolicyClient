import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef, useState } from 'react'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslation } from 'react-i18next'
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
  email: z.email('auth.login.errors.validEmail'),
  password: z.string().min(1, 'auth.login.errors.enterPassword'),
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
  const { t } = useTranslation()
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
          message: cause instanceof Error && cause.message ? cause.message : t('auth.invite.errorFallback'),
        })
      })
    return () => { cancelled = true }
  }, [token, retryCount, t])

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
        setDisabledError(t('auth.invite.accessOffError'))
        return
      }
      if (status === 404 || status === 422 || code === 'invite_unavailable' || code === 'validation_error') {
        clearPendingInviteToken()
        setInspectState({ kind: 'invalid' })
        return
      }
      setAcceptError(cause instanceof Error && cause.message ? cause.message : t('auth.invite.acceptError'))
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

  const showLoading = useLoadingIndicator(authLoading || inspectState.kind === 'loading')
  if (authLoading || inspectState.kind === 'loading' || showLoading) {
    return (
      <AuthSplitLayout>
        <LoadingStatus visible={showLoading} className="invite-page-skeleton" label={t('auth.invite.checking')}>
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
            title={t('auth.invite.errorTitle')}
            description={inspectState.message}
            headingRef={headingRef}
            action={{ label: t('auth.invite.tryAgain'), onClick: () => { setInspectState({ kind: 'loading' }); setRetryCount((count) => count + 1) } }}
            secondaryAction={{ label: t('auth.invite.goHome'), href: '/', onClick: clearPendingInviteToken }}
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
            title={t('auth.invite.invalidTitle')}
            description={t('auth.invite.invalidDesc')}
            headingRef={headingRef}
            action={{ label: t('auth.invite.signIn'), onClick: () => navigate('/login') }}
            secondaryAction={{ label: t('auth.invite.haveJoinCode'), href: '/' }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  const { info } = inspectState
  const workspaceName = displayWorkspaceName(info.workspaceName)
  const inviterName = info.inviterName || t('auth.invite.inviterFallback')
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
            title={t('auth.invite.accessOffTitle')}
            description={disabledError}
            headingRef={headingRef}
            action={{ label: t('auth.invite.goHome'), onClick: handleDismissToHome }}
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
            title={t('auth.invite.wrongTitle')}
            description={t('auth.invite.wrongDesc', { masked: maskedEmail, email: user.email })}
            headingRef={headingRef}
            action={{ label: authBusy ? t('auth.invite.signingOut') : t('auth.invite.signOutContinue'), busy: authBusy, onClick: () => void handleSignOutAndContinue() }}
            secondaryAction={{ label: t('auth.invite.staySignedIn'), onClick: handleDismissToHome }}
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
          title={t('auth.invite.joinTitle', { name: workspaceName })}
          description={t('auth.invite.joinDesc', { inviter: inviterName, email: user.email })}
          headingRef={headingRef}
          action={{ label: accepting ? t('auth.invite.accepting') : t('auth.invite.accept'), busy: accepting, onClick: () => void handleAccept() }}
          secondaryAction={{ label: t('auth.invite.notNow'), disabled: accepting, onClick: handleDismissToHome }}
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
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const form = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '' },
  })
  const { errors, isSubmitting } = useFormState({ control: form.control })
  const errorText = (message?: string): string | undefined => message ? String(t(message as never)) : undefined

  async function submit(values: SignInValues) {
    setError('')
    try {
      await signIn(values.email, values.password)
    } catch (cause) {
      const limited = signInRateLimitMessage(cause)
      const raw = cause instanceof Error ? cause.message : t('auth.invite.signInError')
      setError(limited ?? (raw === 'Invalid login credentials' ? t('auth.login.errors.invalidCredentials') : raw))
    }
  }

  return (
    <>
      <div className="login-welcome">
        <h2>{t('auth.invite.signInJoinTitle', { name: workspaceName })}</h2>
        <p>{t('auth.invite.signInJoinBody', { inviter: inviterName, email: maskedEmail })}</p>
      </div>
      {error && <div role="alert" className="login-alert">{error}</div>}
      <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
        <Field className="login-field" data-invalid={Boolean(errors.email) || undefined}>
          <FieldLabel htmlFor="invite-login-email">{t('auth.login.emailLabel')}</FieldLabel>
          <Input
            id="invite-login-email"
            {...form.register('email')}
            type="email"
            autoComplete="email"
            autoFocus
            placeholder={t('auth.login.emailPlaceholder')}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'invite-login-email-error' : undefined}
          />
          {errors.email && <FieldError id="invite-login-email-error">{errorText(errors.email.message)}</FieldError>}
        </Field>
        <Field className="login-field" data-invalid={Boolean(errors.password) || undefined}>
          <FieldLabel htmlFor="invite-login-password">{t('auth.login.passwordLabel')}</FieldLabel>
          <Input
            id="invite-login-password"
            {...form.register('password')}
            type="password"
            autoComplete="current-password"
            placeholder={t('auth.login.passwordPlaceholder')}
            aria-invalid={Boolean(errors.password)}
            aria-describedby={errors.password ? 'invite-login-password-error' : undefined}
          />
          {errors.password && <FieldError id="invite-login-password-error">{errorText(errors.password.message)}</FieldError>}
        </Field>
        <button
          type="button"
          className="forgot-link"
          onClick={() => navigate('/forgot-password', { state: { email: form.getValues('email').trim() } })}
        >
          {t('auth.login.forgot')}
        </button>
        <Button type="submit" className="login-submit" disabled={isSubmitting}>
          {isSubmitting ? t('auth.login.submitting') : t('auth.login.signIn')}
          <ArrowRight size={15} />
        </Button>
      </form>
      <div className="login-switch">
        {t('auth.invite.noAccount')} <button type="button" onClick={onCreateAccount}>{t('auth.invite.createOne')}</button>
      </div>
    </>
  )
}
