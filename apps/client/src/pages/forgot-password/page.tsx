import { useEffect, useRef, useState } from 'react'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useLocation, useNavigate } from 'react-router'
import { ArrowRight } from 'lucide-react'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { StateView } from '@/components/state-view/state-view'
import { LockedIllustration } from '@/components/illustrations/locked-illustration'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { authService } from '@/libs/auth'
import { useAuthCapabilities } from '@/libs/auth/hooks'
import {
  formatCooldown,
  getApiErrorMeta,
  nextCooldownWindow,
  rateLimitWaitText,
} from '@/libs/auth/account-proofs'
import './recovery.css'

const forgotSchema = z.object({
  email: z.email('Enter a valid email address.'),
})
type ForgotValues = z.infer<typeof forgotSchema>

function initialEmailFromState(state: unknown): string {
  if (!state || typeof state !== 'object') return ''
  const raw = (state as { email?: unknown }).email
  return typeof raw === 'string' ? raw.trim() : ''
}

export function ForgotPasswordPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const capabilities = useAuthCapabilities()
  const noEmailRecovery = capabilities.data?.passwordRecovery === 'contactPlatformOwner'

  const [sentEmail, setSentEmail] = useState<string | null>(null)
  const [cooldownEnd, setCooldownEnd] = useState<number>(0)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())
  const [error, setError] = useState('')
  const [resending, setResending] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)

  const form = useForm<ForgotValues>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: initialEmailFromState(location.state) },
  })
  const { errors, isSubmitting } = useFormState({ control: form.control })

  const remainingSeconds = cooldownEnd > nowMs ? Math.ceil((cooldownEnd - nowMs) / 1000) : 0

  useEffect(() => {
    if (cooldownEnd <= Date.now()) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNowMs(current)
      if (current >= cooldownEnd) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownEnd])

  useEffect(() => {
    if (noEmailRecovery || sentEmail) headingRef.current?.focus()
  }, [noEmailRecovery, sentEmail])

  async function requestLink(email: string, isResend = false) {
    setError('')
    try {
      await authService.requestPasswordReset(email)
      setSentEmail(email)
      const window = nextCooldownWindow()
      setNowMs(window.now)
      setCooldownEnd(window.end)
      if (isResend) setAnnouncement('A new reset email was requested.')
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.status === 429 || meta.code === 'rate_limited') {
        setError(rateLimitWaitText(meta.retryAfterSeconds))
        return
      }
      if (meta.status === 422 || meta.code === 'validation_error') {
        form.setError('email', { message: 'Enter a valid email address.' })
        form.setFocus('email')
        return
      }
      setError(meta.message || 'Couldn’t send the request. Check your connection and try again.')
    }
  }

  async function submit(values: ForgotValues) {
    await requestLink(values.email.trim())
  }

  async function handleResend() {
    if (!sentEmail || resending || remainingSeconds > 0) return
    setResending(true)
    try {
      await requestLink(sentEmail, true)
    } finally {
      setResending(false)
    }
  }

  if (capabilities.isLoading) {
    return (
      <AuthSplitLayout footer="">
        <LoadingStatus className="invite-page-skeleton" label="Loading password reset">
          <Skeleton className="h-7 w-56 max-w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-10 w-full mt-2" />
        </LoadingStatus>
      </AuthSplitLayout>
    )
  }

  if (noEmailRecovery) {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="no-access"
            illustration={<LockedIllustration />}
            title="You can’t reset your password by email"
            description="Ask your platform owner for a one-time reset link."
            headingRef={headingRef}
            action={{ label: 'Back to sign in', onClick: () => navigate('/login') }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (sentEmail) {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          {error && <div role="alert" className="login-alert recovery-state-alert">{error}</div>}
          <span className="sr-only" role="status">{announcement}</span>
          <StateView
            kind="done"
            illustration={<WaitingIllustration />}
            title="Check your email"
            description={`If we can send a reset link to ${sentEmail}, it will arrive by email. It works once, for 1 hour. Nothing there? Look in the spam folder, or ask your platform owner for a link.`}
            headingRef={headingRef}
            action={{ label: 'Back to sign in', onClick: () => navigate('/login') }}
            secondaryAction={{
              label: remainingSeconds > 0
                ? `Send again in ${formatCooldown(remainingSeconds)}`
                : (resending ? 'Sending…' : 'Send again'),
              disabled: remainingSeconds > 0 || resending,
              onClick: () => void handleResend(),
            }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  return (
    <AuthSplitLayout footer="">
      <button type="button" className="recovery-back" onClick={() => navigate('/login')}>
        Back to sign in
      </button>
      <div className="login-welcome">
        <h2>Reset your password</h2>
        <p>Enter your email address. We’ll send you a link to choose a new password.</p>
      </div>
      {error && <div role="alert" className="login-alert">{error}</div>}
      <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
        <Field className="login-field" data-invalid={Boolean(errors.email) || undefined}>
          <FieldLabel htmlFor="forgot-email">Email address</FieldLabel>
          <Input
            id="forgot-email"
            {...form.register('email')}
            type="email"
            autoComplete="email"
            autoFocus
            placeholder="you@company.com"
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'forgot-email-error' : undefined}
          />
          {errors.email && <FieldError id="forgot-email-error" className="recovery-field-error">{errors.email.message}</FieldError>}
        </Field>
        <Button type="submit" className="login-submit" disabled={isSubmitting}>
          {isSubmitting ? 'Sending…' : 'Send reset link'}
          <ArrowRight size={15} />
        </Button>
      </form>
    </AuthSplitLayout>
  )
}
