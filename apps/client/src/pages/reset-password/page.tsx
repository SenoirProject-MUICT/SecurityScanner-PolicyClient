import { useEffect, useRef, useState } from 'react'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useLocation, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { StateView } from '@/components/state-view/state-view'
import { CaughtUpIllustration } from '@/components/illustrations/caught-up-illustration'
import { LostPageIllustration } from '@/components/illustrations/lost-page-illustration'
import { UnpluggedIllustration } from '@/components/illustrations/unplugged-illustration'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { authService } from '@/libs/auth'
import { useAuthCapabilities } from '@/libs/auth/hooks'
import {
  clearProofHashFromUrl,
  getApiErrorMeta,
  installNoReferrerMeta,
  rateLimitWaitText,
  readProofTokenFromHash,
} from '@/libs/auth/account-proofs'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH, PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import '@/pages/forgot-password/recovery.css'

const resetSchema = z.object({
  newPassword: z.string()
    .min(MIN_PASSWORD_LENGTH, 'Use at least 8 characters.')
    .refine(isPasswordWithinByteLimit, PASSWORD_BYTE_LIMIT_MESSAGE),
  confirmPassword: z.string().min(1, 'The two passwords don’t match.'),
}).superRefine((values, ctx) => {
  if (values.confirmPassword && values.confirmPassword !== values.newPassword) {
    ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'The two passwords don’t match.' })
  }
})
type ResetValues = z.infer<typeof resetSchema>

type PageOutcome =
  | { kind: 'form' }
  | { kind: 'done' }
  | { kind: 'dead' }
  | { kind: 'rejected'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'unknown'; message: string }

function captureResetToken(): string | null {
  const fromHash = readProofTokenFromHash(window.location.hash)
  if (window.location.hash) clearProofHashFromUrl()
  return fromHash
}

export function ResetPasswordPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [captured, setCaptured] = useState<{ token: string | null; version: number; hash: string }>(() => ({
    token: captureResetToken(),
    version: 0,
    hash: location.hash,
  }))

  // Adjust state during render when React Router receives a new fragment on the same route.
  if (location.hash && location.hash !== captured.hash) {
    setCaptured({
      token: readProofTokenFromHash(location.hash),
      version: captured.version + 1,
      hash: location.hash,
    })
  }

  useEffect(() => installNoReferrerMeta(), [])

  useEffect(() => {
    if (!location.hash) return
    clearProofHashFromUrl()
    navigate(`${location.pathname}${location.search}`, { replace: true })
  }, [location.hash, location.pathname, location.search, navigate])

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash) {
        const rawHash = window.location.hash
        const nextToken = captureResetToken()
        setCaptured((current) => ({ token: nextToken, version: current.version + 1, hash: rawHash }))
        navigate(`${location.pathname}${location.search}`, { replace: true })
      }
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [location.pathname, location.search, navigate])

  return <ResetPasswordInner key={captured.version} initialToken={captured.token} />
}

function ResetPasswordInner({ initialToken }: { initialToken: string | null }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const capabilities = useAuthCapabilities()
  const noEmailRecovery = capabilities.data?.passwordRecovery === 'contactPlatformOwner'

  // Token lives strictly in component memory — never in localStorage, sessionStorage, logs, or query cache.
  const [token, setToken] = useState<string | null>(initialToken)
  const [outcome, setOutcome] = useState<PageOutcome>(() => (token ? { kind: 'form' } : { kind: 'dead' }))
  const [formError, setFormError] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)

  const form = useForm<ResetValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
    shouldFocusError: true,
  })
  const { errors, isSubmitting } = useFormState({ control: form.control })

  useEffect(() => {
    if (outcome.kind !== 'form') headingRef.current?.focus()
  }, [outcome.kind])

  async function submit(values: ResetValues) {
    if (!token) {
      setOutcome({ kind: 'dead' })
      return
    }
    setFormError('')
    try {
      await authService.completePasswordReset(token, values.newPassword)
      // Drop the token and clear any local session/workspace cache immediately.
      setToken(null)
      form.reset()
      useAuthStore.setState({ user: null })
      useWorkspaceStore.getState().resetSelection()
      queryClient.clear()
      setOutcome({ kind: 'done' })
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.code === 'reset_unavailable' || meta.status === 404) {
        setToken(null)
        form.reset()
        setOutcome({ kind: 'dead' })
        return
      }
      if (meta.code === 'password_rejected') {
        // The server already used up the link when Auth rejected the password.
        setToken(null)
        form.reset()
        setOutcome({
          kind: 'rejected',
          message: meta.message || 'This password doesn’t meet the password rules. Ask for a new link and choose a different one.',
        })
        return
      }
      if (meta.code === 'reset_outcome_unknown') {
        // Do NOT retry automatically. Drop the token so it cannot be re-submitted accidentally.
        setToken(null)
        form.reset()
        setOutcome({
          kind: 'unknown',
          message: 'We couldn’t check if your new password was saved. Try to sign in with it. If that doesn’t work, ask for a new link.',
        })
        return
      }
      if (meta.code === 'temporarily_unavailable') {
        // Auth refused with a non-weak error; the link is used up.
        setToken(null)
        form.reset()
        setOutcome({
          kind: 'unavailable',
          message: meta.message || 'We couldn’t save your new password. Try again later with a new link.',
        })
        return
      }
      if (meta.code === 'recovery_in_progress' || meta.status === 409) {
        // Link is NOT used up; keep it in memory so the user can retry later.
        setFormError(meta.message || 'This password is already being changed. Try again in a few minutes.')
        return
      }
      if (meta.code === 'validation_error' || meta.status === 422) {
        const fieldMsg = meta.fields?.newPassword || meta.message || 'Use at least 8 characters.'
        form.setError('newPassword', { message: fieldMsg })
        form.setFocus('newPassword')
        return
      }
      if (meta.code === 'rate_limited' || meta.status === 429) {
        setFormError(rateLimitWaitText(meta.retryAfterSeconds))
        return
      }
      setFormError(meta.message || 'Couldn’t save your new password. Check your connection and try again.')
    }
  }

  if (outcome.kind === 'done') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="done"
            illustration={<CaughtUpIllustration />}
            title="Your password is changed"
            description="You’re signed out everywhere. Sign in with your new password."
            headingRef={headingRef}
            action={{ label: 'Sign in', onClick: () => navigate('/login', { replace: true }) }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (outcome.kind === 'dead') {
    if (capabilities.isLoading) {
      return (
        <AuthSplitLayout footer="">
          <LoadingStatus className="invite-page-skeleton" label="Loading reset options">
            <Skeleton className="h-7 w-56 max-w-full" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-10 w-full mt-2" />
          </LoadingStatus>
        </AuthSplitLayout>
      )
    }
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="not-found"
            illustration={<LostPageIllustration />}
            title="This reset link doesn’t work any more"
            description={noEmailRecovery
              ? 'Each link works once and only for a short time. Your password hasn’t changed. Ask your platform owner for a new link.'
              : 'Each link works once and only for a short time. Your password hasn’t changed.'}
            headingRef={headingRef}
            action={noEmailRecovery
              ? { label: 'Back to sign in', onClick: () => navigate('/login', { replace: true }) }
              : { label: 'Get a new link', onClick: () => navigate('/forgot-password', { replace: true }) }}
            secondaryAction={noEmailRecovery ? undefined : { label: 'Back to sign in', href: '/login' }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (outcome.kind === 'rejected' || outcome.kind === 'unavailable') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="error"
            illustration={<UnpluggedIllustration />}
            title={outcome.kind === 'rejected' ? 'Choose a different password' : 'Couldn’t save your new password'}
            description={outcome.message}
            headingRef={headingRef}
            action={noEmailRecovery
              ? { label: 'Back to sign in', onClick: () => navigate('/login', { replace: true }) }
              : { label: 'Get a new link', onClick: () => navigate('/forgot-password', { replace: true }) }}
            secondaryAction={noEmailRecovery ? undefined : { label: 'Back to sign in', href: '/login' }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (outcome.kind === 'unknown') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="error"
            illustration={<UnpluggedIllustration />}
            title="Couldn’t check your new password"
            description={outcome.message}
            headingRef={headingRef}
            action={{ label: 'Sign in', onClick: () => navigate('/login', { replace: true }) }}
            secondaryAction={noEmailRecovery ? undefined : { label: 'Get a new link', href: '/forgot-password' }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  return (
    <AuthSplitLayout footer="">
      <div className="login-welcome">
        <h2>Choose a new password</h2>
        <p>Saving it signs you out on every device, also this one.</p>
      </div>
      {formError && <div role="alert" className="login-alert">{formError}</div>}
      <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
        <Field className="login-field" data-invalid={Boolean(errors.newPassword) || undefined}>
          <FieldLabel htmlFor="reset-new-password">New password</FieldLabel>
          <Input
            id="reset-new-password"
            {...form.register('newPassword')}
            type="password"
            autoComplete="new-password"
            autoFocus
            placeholder="At least 8 characters"
            aria-invalid={Boolean(errors.newPassword)}
            aria-describedby={errors.newPassword ? 'reset-new-password-error' : undefined}
          />
          {errors.newPassword && <FieldError id="reset-new-password-error" className="recovery-field-error">{errors.newPassword.message}</FieldError>}
        </Field>
        <Field className="login-field" data-invalid={Boolean(errors.confirmPassword) || undefined}>
          <FieldLabel htmlFor="reset-confirm-password">New password again</FieldLabel>
          <Input
            id="reset-confirm-password"
            {...form.register('confirmPassword')}
            type="password"
            autoComplete="new-password"
            placeholder="Type it again"
            aria-invalid={Boolean(errors.confirmPassword)}
            aria-describedby={errors.confirmPassword ? 'reset-confirm-password-error' : undefined}
          />
          {errors.confirmPassword && <FieldError id="reset-confirm-password-error" className="recovery-field-error">{errors.confirmPassword.message}</FieldError>}
        </Field>
        <Button type="submit" className="login-submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Save new password'}
          <ArrowRight size={15} />
        </Button>
      </form>
    </AuthSplitLayout>
  )
}
