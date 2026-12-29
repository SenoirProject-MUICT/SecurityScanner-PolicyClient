import { ConnectionNotice } from '@/components/connection-notice'
import { isUnencryptedPage } from '@/libs/platform/connection'
import { useEffect, useRef, useState } from 'react'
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
import { useAuthCapabilities, useAuthMutations } from '@/libs/auth/hooks'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { BRAND } from '@/constants/brand'
import { clearProofHashFromUrl, installNoReferrerMeta, readProofTokenFromHash } from '@/libs/auth/account-proofs'
import { isPasswordWithinByteLimit, PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
import { signInRateLimitMessage } from '@/libs/auth/rate-limit'
import { clearPendingInviteToken, formatMaskedEmail, isSafeRelativeRedirect, readPendingInviteToken } from '@/libs/workspaces/email-invites'
import { usePublicMaintenance } from '@/libs/platform/hooks'
import { MaintenancePage } from '@/components/maintenance/maintenance-page'
import { apiRequest, HttpMethod } from '@/libs/api/client'
import { ApiRoute } from '@/libs/api/routes'
import { inspectEmailInvite, type InspectedEmailInvite } from '@/libs/workspaces'
import type { RegistrationAdmission } from '@/libs/auth/types'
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

function captureRegistrationToken(isRegisterRoute: boolean): string | null {
  const fromHash = readProofTokenFromHash(window.location.hash)
  if (window.location.hash && (isRegisterRoute || fromHash)) clearProofHashFromUrl()
  return fromHash
}

export function LoginPage() {
  const { user } = useAuth()
  const { signIn, signUp } = useAuthMutations()
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const isRegisterRoute = location.pathname === '/register'
  const [isCreating, setIsCreating] = useState(() => searchParams.get('mode') === 'create' || isRegisterRoute)
  const [capturedProof, setCapturedProof] = useState<{ token: string | null; version: number; hash: string }>(() => ({
    token: captureRegistrationToken(isRegisterRoute),
    version: 0,
    hash: location.hash,
  }))
  const [invite, setInvite] = useState<InspectedEmailInvite | 'unavailable'>()
  const shouldFocus = useRef(false)
  const [proofResult, setProofResult] = useState<{ version: number; kind: 'open' | 'joinCode' | 'unavailable' }>()
  const [joinCode, setJoinCode] = useState('')
  const [showAccessHelp, setShowAccessHelp] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  // Adjust state during render when React Router receives a new fragment on the same route.
  if (location.hash && location.hash !== capturedProof.hash && (isRegisterRoute || readProofTokenFromHash(location.hash))) {
    const nextToken = readProofTokenFromHash(location.hash)
    setCapturedProof({ token: nextToken, version: capturedProof.version + 1, hash: location.hash })
    if (isRegisterRoute) setIsCreating(true)
    setJoinCode('')
    setError('')
    setMessage('')
  }
  const emailProofToken = capturedProof.token ?? undefined
  const proofKind = proofResult?.version === capturedProof.version ? proofResult.kind : undefined
  const capabilities = useAuthCapabilities(isCreating && !emailProofToken)
  const inviteToken = isCreating && location.state?.from === '/invite' ? readPendingInviteToken() : null
  const openRegistration = !capabilities.isError && capabilities.data?.registrationPolicyAvailable === true && capabilities.data.registration === 'open'
  const needsCode = isCreating && !inviteToken && (emailProofToken ? proofKind === 'joinCode' : !openRegistration)
  const sendLink = isProd && isCreating && !inviteToken && !emailProofToken && capabilities.data?.emailLinkState === 'available'
  const waiting = isCreating && (inviteToken ? !invite : emailProofToken ? !proofKind : capabilities.isPending)
  const invalidLink = isCreating && (inviteToken ? invite === 'unavailable' : isRegisterRoute && (!emailProofToken || proofKind === 'unavailable'))
  const inviteDetails = inviteToken && invite && invite !== 'unavailable' ? invite : null
  useEffect(() => {
    if (!isRegisterRoute && !emailProofToken) return
    return installNoReferrerMeta()
  }, [isRegisterRoute, emailProofToken])
  useEffect(() => {
    if (!location.hash || (!isRegisterRoute && !readProofTokenFromHash(location.hash))) return
    clearProofHashFromUrl()
    navigate(`${location.pathname}${location.search}`, { replace: true })
  }, [isRegisterRoute, location.hash, location.pathname, location.search, navigate])
  useEffect(() => {
    const onHashChange = () => {
      const rawHash = window.location.hash
      if (!rawHash) return
      const nextToken = readProofTokenFromHash(rawHash)
      if (!isRegisterRoute && !nextToken) return
      clearProofHashFromUrl()
      setCapturedProof((current) => ({ token: nextToken, version: current.version + 1, hash: rawHash }))
      if (isRegisterRoute) setIsCreating(true)
      setJoinCode('')
      setError('')
      setMessage('')
      navigate(`${location.pathname}${location.search}`, { replace: true })
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [isRegisterRoute, location.pathname, location.search, navigate])
  useEffect(() => {
    if (!inviteToken) return
    let active = true
    void inspectEmailInvite(inviteToken).then(
      (details) => { if (active) setInvite(details) },
      () => { if (active) setInvite('unavailable') },
    )
    return () => { active = false }
  }, [inviteToken])
  useEffect(() => {
    if (!emailProofToken) return
    let active = true
    const controller = new AbortController()
    const version = capturedProof.version
    void apiRequest<{ admission: 'open' | 'joinCode' }>(
      ApiRoute.auth.inspectRegistrationEmail,
      { method: HttpMethod.Post, data: { token: emailProofToken }, signal: controller.signal },
      false,
    ).then(
      (result) => { if (active) setProofResult({ version, kind: result.admission }) },
      () => { if (active) setProofResult({ version, kind: 'unavailable' }) },
    )
    return () => { active = false; controller.abort() }
  }, [emailProofToken, capturedProof.version])
  const form = useForm<Values>({ resolver: zodResolver(isCreating ? (sendLink ? signInSchema.extend({ password: z.string() }) : signUpSchema) : signInSchema), defaultValues: { name: '', email: '', password: '' } })
  // useFormState rather than form.formState, which the React Compiler can leave showing a stale render.
  const { errors, isSubmitting } = useFormState({ control: form.control })
  const setFocus = form.setFocus
  useEffect(() => {
    if (waiting || !shouldFocus.current) return
    shouldFocus.current = false
    if (!invalidLink) {
      if (needsCode) document.getElementById('login-join-code')?.focus()
      else setFocus(isCreating && !sendLink ? 'name' : 'email')
    }
  }, [invalidLink, isCreating, needsCode, sendLink, setFocus, waiting])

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
        if (waiting || invalidLink) return
        if (needsCode && !joinCode.trim()) {
          setError('Enter a join code from your team.')
          return
        }
        const admission: RegistrationAdmission = inviteToken
          ? { kind: 'invite', token: inviteToken }
          : needsCode ? { kind: 'joinCode', code: joinCode.trim() } : { kind: 'open' }
        if (sendLink) {
          if (isProd) await apiRequest(ApiRoute.auth.registrationEmail, { method: HttpMethod.Post, data: { email: values.email, admission } }, false)
          setMessage('Check your email for a link to finish your account.')
          return
        }
        const created = await signUp(values.email, values.password, values.name.trim(), { admission, emailProofToken })
        if (created) {
          if (inviteToken && isProd) clearPendingInviteToken()
          navigate(inviteToken && isProd ? '/' : redirectTo, { replace: true })
        }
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
    shouldFocus.current = true
    flushSync(() => { setIsCreating((value) => !value); setError(''); setMessage('') })
    form.clearErrors()
  }

  async function continueAsDemo() {
    setError(''); setMessage('')
    try { await signIn('alex@zentra.demo', 'demo-password'); navigate('/', { replace: true }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open the demo workspace.') }
  }

  return (
    <AuthSplitLayout>
          <div className="login-welcome">
            <h2>{inviteDetails ? `Join ${inviteDetails.workspaceName}` : isCreating ? 'Create your account' : 'Welcome back'}</h2>
            <p>{inviteDetails ? `${inviteDetails.inviterName} invited you. You’ll join as a Reviewer and can read the workspace’s policies and pull requests.` : isCreating ? (needsCode ? 'This Zentra is invite only. Open your invite link, or enter a join code from your team.' : 'Set up an account to keep your team’s policies together.') : 'Sign in to continue to your policy workspace.'}</p>
          </div>
          <ConnectionNotice before="sign-in" />
          {error && <div role="alert" className="login-alert">{error}</div>}
          {message && <div role="status" className="login-success">{message}</div>}
          {waiting && <p role="status">Checking registration…</p>}
          {invalidLink && <p role="alert">This link doesn’t work. Ask for a new link or sign in if you already have an account.</p>}
          {!waiting && !invalidLink && <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
            {needsCode && <Field className="login-field">
              <FieldLabel htmlFor="login-join-code">Join code</FieldLabel>
              <Input id="login-join-code" value={joinCode} onChange={(event) => setJoinCode(event.target.value)} maxLength={64} autoComplete="off" />
              <p>Codes start with PD- and expire after 1, 7 or 30 days.</p>
            </Field>}
            {isCreating && !sendLink && (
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
              {inviteDetails && <p>The invitation is for {formatMaskedEmail(inviteDetails.maskedEmail)}. Type the full address.</p>}
              {errors.email && <FieldError id="login-email-error">{errors.email.message}</FieldError>}
            </Field>
            {sendLink && <p>We’ll email you a link to finish your account.</p>}
            {!sendLink && <Field className="login-field" data-invalid={Boolean(errors.password) || undefined}>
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
            </Field>}
            {!isCreating && <button type="button" className="forgot-link" onClick={() => navigate('/forgot-password', { state: { email: form.getValues('email').trim() } })}>Forgot password?</button>}
            <Button type="submit" className="login-submit" disabled={isSubmitting}>{isSubmitting ? 'One moment…' : isCreating ? (sendLink ? 'Send me the link' : needsCode || inviteToken ? 'Create account and join' : 'Create account') : 'Sign in'}<ArrowRight size={15} /></Button>
          </form>}
          {!waiting && !invalidLink && needsCode && <>
            <button type="button" className="forgot-link" aria-expanded={showAccessHelp} onClick={() => setShowAccessHelp((shown) => !shown)}>I don’t have a link or a code</button>
            {showAccessHelp && <p>Ask someone on your team who already uses Zentra. The owner of a workspace can send you an invite link or give you a join code.</p>}
          </>}
          {isCreating && openRegistration && !inviteToken && !emailProofToken && <p className="login-help">Have a join code? Enter it after you create your account.</p>}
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
