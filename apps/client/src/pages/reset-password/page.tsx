import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useEffect, useRef, useState } from 'react'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslation } from 'react-i18next'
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
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH } from '@/libs/auth/password'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import '@/pages/forgot-password/recovery.css'

const resetSchema = z.object({
  newPassword: z.string()
    .min(MIN_PASSWORD_LENGTH, 'auth.login.errors.passwordShort')
    .refine(isPasswordWithinByteLimit, 'auth.login.errors.passwordBytes'),
  confirmPassword: z.string().min(1, 'auth.reset.mismatch'),
}).superRefine((values, ctx) => {
  if (values.confirmPassword && values.confirmPassword !== values.newPassword) {
    ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'auth.reset.mismatch' })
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
  const { t } = useTranslation()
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
  const errorText = (message?: string): string | undefined => message ? String(t(message as never)) : undefined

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
          message: meta.message || t('auth.reset.rejectedFallback'),
        })
        return
      }
      if (meta.code === 'reset_outcome_unknown') {
        // Do NOT retry automatically. Drop the token so it cannot be re-submitted accidentally.
        setToken(null)
        form.reset()
        setOutcome({
          kind: 'unknown',
          message: t('auth.reset.unknownMessage'),
        })
        return
      }
      if (meta.code === 'temporarily_unavailable') {
        // Auth refused with a non-weak error; the link is used up.
        setToken(null)
        form.reset()
        setOutcome({
          kind: 'unavailable',
          message: meta.message || t('auth.reset.unavailableFallback'),
        })
        return
      }
      if (meta.code === 'recovery_in_progress' || meta.status === 409) {
        // Link is NOT used up; keep it in memory so the user can retry later.
        setFormError(meta.message || t('auth.reset.inProgressFallback'))
        return
      }
      if (meta.code === 'validation_error' || meta.status === 422) {
        const fieldMsg = meta.fields?.newPassword || meta.message || t('auth.reset.passwordRule')
        form.setError('newPassword', { message: fieldMsg })
        form.setFocus('newPassword')
        return
      }
      if (meta.code === 'rate_limited' || meta.status === 429) {
        setFormError(rateLimitWaitText(meta.retryAfterSeconds))
        return
      }
      setFormError(meta.message || t('auth.reset.saveError'))
    }
  }

  const showLoading = useLoadingIndicator(outcome.kind === 'dead' && capabilities.isLoading)
  if (outcome.kind === 'done') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="done"
            illustration={<CaughtUpIllustration />}
            title={t('auth.reset.doneTitle')}
            description={t('auth.reset.doneDesc')}
            headingRef={headingRef}
            action={{ label: t('auth.reset.signIn'), onClick: () => navigate('/login', { replace: true }) }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (outcome.kind === 'dead') {
    if (capabilities.isLoading || showLoading) {
      return (
        <AuthSplitLayout footer="">
          <LoadingStatus visible={showLoading} className="invite-page-skeleton" label={t('auth.reset.loading')}>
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
            title={t('auth.reset.deadTitle')}
            description={noEmailRecovery ? t('auth.reset.deadDescOwner') : t('auth.reset.deadDesc')}
            headingRef={headingRef}
            action={noEmailRecovery
              ? { label: t('auth.reset.back'), onClick: () => navigate('/login', { replace: true }) }
              : { label: t('auth.reset.newLink'), onClick: () => navigate('/forgot-password', { replace: true }) }}
            secondaryAction={noEmailRecovery ? undefined : { label: t('auth.reset.back'), href: '/login' }}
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
            title={outcome.kind === 'rejected' ? t('auth.reset.rejectedTitle') : t('auth.reset.failedTitle')}
            description={outcome.message}
            headingRef={headingRef}
            action={noEmailRecovery
              ? { label: t('auth.reset.back'), onClick: () => navigate('/login', { replace: true }) }
              : { label: t('auth.reset.newLink'), onClick: () => navigate('/forgot-password', { replace: true }) }}
            secondaryAction={noEmailRecovery ? undefined : { label: t('auth.reset.back'), href: '/login' }}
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
            title={t('auth.reset.unknownTitle')}
            description={outcome.message}
            headingRef={headingRef}
            action={{ label: t('auth.reset.signIn'), onClick: () => navigate('/login', { replace: true }) }}
            secondaryAction={noEmailRecovery ? undefined : { label: t('auth.reset.newLink'), href: '/forgot-password' }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  return (
    <AuthSplitLayout footer="">
      <div className="login-welcome">
        <h2>{t('auth.reset.title')}</h2>
        <p>{t('auth.reset.lede')}</p>
      </div>
      {formError && <div role="alert" className="login-alert">{formError}</div>}
      <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
        <Field className="login-field" data-invalid={Boolean(errors.newPassword) || undefined}>
          <FieldLabel htmlFor="reset-new-password">{t('auth.reset.newPassword')}</FieldLabel>
          <Input
            id="reset-new-password"
            {...form.register('newPassword')}
            type="password"
            autoComplete="new-password"
            autoFocus
            placeholder={t('auth.reset.newPasswordPlaceholder')}
            aria-invalid={Boolean(errors.newPassword)}
            aria-describedby={errors.newPassword ? 'reset-new-password-error' : undefined}
          />
          {errors.newPassword && <FieldError id="reset-new-password-error" className="recovery-field-error">{errorText(errors.newPassword.message)}</FieldError>}
        </Field>
        <Field className="login-field" data-invalid={Boolean(errors.confirmPassword) || undefined}>
          <FieldLabel htmlFor="reset-confirm-password">{t('auth.reset.again')}</FieldLabel>
          <Input
            id="reset-confirm-password"
            {...form.register('confirmPassword')}
            type="password"
            autoComplete="new-password"
            placeholder={t('auth.reset.againPlaceholder')}
            aria-invalid={Boolean(errors.confirmPassword)}
            aria-describedby={errors.confirmPassword ? 'reset-confirm-password-error' : undefined}
          />
          {errors.confirmPassword && <FieldError id="reset-confirm-password-error" className="recovery-field-error">{errorText(errors.confirmPassword.message)}</FieldError>}
        </Field>
        <Button type="submit" className="login-submit" disabled={isSubmitting} aria-busy={isSubmitting || undefined}>
          <ButtonSpinner active={isSubmitting} />
          {isSubmitting ? t('auth.reset.saving') : t('auth.reset.save')}
          <ArrowRight size={15} />
        </Button>
      </form>
    </AuthSplitLayout>
  )
}
