import { ConnectionNotice } from '@/components/connection-notice'
import { isUnencryptedPage } from '@/libs/platform/connection'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Navigate, useLocation, useNavigate, useSearchParams, Link } from 'react-router'
import { ArrowRight, Fingerprint, LockKeyhole } from 'lucide-react'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { BRAND } from '@/constants/brand'
import { isPasswordWithinByteLimit, PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
import { signInRateLimitMessage } from '@/libs/auth/rate-limit'
import { isSafeRelativeRedirect } from '@/libs/workspaces/email-invites'
import { usePublicMaintenance } from '@/libs/platform/hooks'
import { MaintenancePage } from '@/components/maintenance/maintenance-page'
import { useMaintenanceStore } from '@/stores/maintenance-store'

const email = z.email('Enter a valid email address.')
// The length rule belongs to new passwords only; sign-in just needs whatever the account already has.
const signInSchema = z.object({ name: z.string(), email, password: z.string().min(1, 'Enter your password.') })
const signUpSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(60, 'Use 60 characters or fewer.'),
  email,
  password: z.string()
    .min(8, 'Use at least 8 characters.')
    .refine(isPasswordWithinByteLimit, PASSWORD_BYTE_LIMIT_MESSAGE),
})
type Values = z.infer<typeof signInSchema>

export function LoginPage() {
  const { user } = useAuth()
  const { signIn, signUp } = useAuthMutations()
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const [isCreating, setIsCreating] = useState(() => searchParams.get('mode') === 'create')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const form = useForm<Values>({ resolver: zodResolver(isCreating ? signUpSchema : signInSchema), defaultValues: { name: '', email: '', password: '' } })
  // useFormState rather than form.formState, which the React Compiler can leave showing a stale render.
  const { errors, isSubmitting } = useFormState({ control: form.control })
  const maintenance = usePublicMaintenance({ poll: false })
  const maintenanceActive = useMaintenanceStore((state) => state.active)
  if (maintenanceActive) return <MaintenancePage />
  const rawFrom = (location.state as { from?: unknown } | null)?.from
  const redirectTo = isSafeRelativeRedirect(rawFrom) ? rawFrom : '/'
  if (user) return <Navigate to={redirectTo} replace />

  async function submit(values: Values) {
    setError(''); setMessage('')
    try {
      if (isCreating) {
        const created = await signUp(values.email, values.password, values.name.trim())
        if (created) navigate(redirectTo, { replace: true })
        else { setIsCreating(false); setMessage('Your account is ready. Check your email to confirm it, then sign in.') }
      } else {
        await signIn(values.email, values.password)
        navigate(redirectTo, { replace: true })
      }
    } catch (cause) {
      const limited = signInRateLimitMessage(cause)
      setError(limited ?? (cause instanceof Error ? friendlyAuthError(cause.message) : `Could not ${isCreating ? 'create your account' : 'sign in'}. Please try again.`))
    }
  }

  function switchMode() {
    // Render the other form before focusing its first field.
    flushSync(() => { setIsCreating((value) => !value); setError(''); setMessage('') })
    form.clearErrors()
    form.setFocus(isCreating ? 'email' : 'name')
  }

  async function continueAsDemo() {
    setError(''); setMessage('')
    try { await signIn('alex@zentra.demo', 'demo-password'); navigate('/', { replace: true }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open the demo workspace.') }
  }

  return (
    <AuthSplitLayout>
          <div className="login-welcome">
            <h2>{isCreating ? 'Create your account' : 'Welcome back'}</h2>
            <p>{isCreating ? 'Set up an account to keep your team’s policies together.' : 'Sign in to continue to your policy workspace.'}</p>
          </div>
          <ConnectionNotice before="sign-in" />
          {error && <div role="alert" className="login-alert">{error}</div>}
          {message && <div role="status" className="login-success">{message}</div>}
          <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
            {isCreating && (
              <Field className="login-field" data-invalid={Boolean(errors.name) || undefined}>
                <FieldLabel htmlFor="login-name">Your name</FieldLabel>
                <Input
                  id="login-name"
                  {...form.register('name')}
                  autoComplete="name"
                  placeholder="e.g. Alex Morgan"
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? 'login-name-error' : undefined}
                />
                {errors.name && <FieldError id="login-name-error">{errors.name.message}</FieldError>}
              </Field>
            )}
            <Field className="login-field" data-invalid={Boolean(errors.email) || undefined}>
              <FieldLabel htmlFor="login-email">Email address</FieldLabel>
              <Input
                id="login-email"
                {...form.register('email')}
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? 'login-email-error' : undefined}
              />
              {errors.email && <FieldError id="login-email-error">{errors.email.message}</FieldError>}
            </Field>
            <Field className="login-field" data-invalid={Boolean(errors.password) || undefined}>
              <FieldLabel htmlFor="login-password">Password</FieldLabel>
              <Input
                id="login-password"
                {...form.register('password')}
                type="password"
                autoComplete={isCreating ? 'new-password' : 'current-password'}
                placeholder={isCreating ? 'At least 8 characters' : 'Your password'}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? 'login-password-error' : undefined}
              />
              {errors.password && <FieldError id="login-password-error">{errors.password.message}</FieldError>}
            </Field>
            {!isCreating && <button type="button" className="forgot-link" onClick={() => setMessage('Password recovery is not available yet. Contact your workspace administrator.')}>Forgot password?</button>}
            <Button type="submit" className="login-submit" disabled={isSubmitting}>{isSubmitting ? 'One moment…' : isCreating ? 'Create account' : 'Sign in'}<ArrowRight size={15} /></Button>
          </form>
          <p className="login-help">Connecting a tool? <Link to="/help/api">Read the API guide</Link></p>
          {maintenance.data?.enabled && (
            <p className="demo-hint" role="status">
              {BRAND.name} is in maintenance. Only the platform owner can sign in.
            </p>
          )}
          <div className="login-switch">{isCreating ? 'Already have an account?' : `New to ${BRAND.name}?`} <button type="button" onClick={switchMode}>{isCreating ? 'Sign in' : 'Create an account'}</button></div>
          {!isProd && <><div className="login-divider"><span>OR</span></div><Button variant="outline" className="demo-button" onClick={() => void continueAsDemo()}><Fingerprint size={15} /> Continue as demo user</Button><p className="demo-hint"><LockKeyhole size={12} /> Mock sign-in stays on this device. Any valid email works.</p></>}
          {isProd && !isUnencryptedPage() && <p className="demo-hint"><LockKeyhole size={12} /> Authentication is securely handled by {BRAND.name}.</p>}
    </AuthSplitLayout>
  )
}

/** Reword Supabase Auth errors that don't tell people what to do next. */
function friendlyAuthError(message: string) {
  if (message === 'User already registered') return 'An account with this email already exists. Sign in instead.'
  if (message === 'Invalid login credentials') return 'That email and password don’t match. Check them and try again.'
  if (/password/i.test(message) && /72\s+characters/i.test(message)) return PASSWORD_BYTE_LIMIT_MESSAGE
  return message
}
