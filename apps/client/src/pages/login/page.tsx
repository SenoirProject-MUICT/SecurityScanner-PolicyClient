import { ConnectionNotice } from '@/components/connection-notice'
import { isUnencryptedPage } from '@/libs/platform/connection'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useForm, useFormState } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Navigate, useLocation, useNavigate, useSearchParams, Link } from 'react-router'
import { ArrowRight, Fingerprint, LockKeyhole } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/stores/auth-store'
import { useAuthCapabilities, useAuthMutations } from '@/libs/auth/hooks'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { BRAND } from '@/constants/brand'
import { clearProofHashFromUrl, installNoReferrerMeta, readProofTokenFromHash } from '@/libs/auth/account-proofs'
import { isPasswordWithinByteLimit } from '@/libs/auth/password'
import { signInRateLimitMessage } from '@/libs/auth/rate-limit'
import i18n from '@/libs/i18n'
import { clearPendingInviteToken, formatMaskedEmail, isSafeRelativeRedirect, readPendingInviteToken } from '@/libs/workspaces/email-invites'
import { usePublicMaintenance } from '@/libs/platform/hooks'
import { MaintenancePage } from '@/components/maintenance/maintenance-page'
import { apiRequest, HttpMethod } from '@/libs/api/client'
import { ApiRoute } from '@/libs/api/routes'
import { inspectEmailInvite, type InspectedEmailInvite } from '@/libs/workspaces'
import type { RegistrationAdmission } from '@/libs/auth/types'
import { isMfaChallengeError, type MfaPendingSignIn } from '@/libs/two-step/types'
import { clearPendingSignIn, getPendingSignIn, setPendingSignIn } from '@/libs/two-step/format'
import { SignInMfaStep } from '@/components/two-step/sign-in-mfa-step'
import { useMaintenanceStore } from '@/stores/maintenance-store'

const email = z.email('auth.login.errors.validEmail')
// The length rule belongs to new passwords only; sign-in just needs whatever the account already has.
const signInSchema = z.object({ name: z.string(), email, password: z.string().min(1, 'auth.login.errors.enterPassword') })
const signUpSchema = z.object({
  name: z.string().trim().min(1, 'auth.login.errors.enterName').max(60, 'auth.login.errors.nameTooLong'),
  email,
  password: z.string()
    .min(8, 'auth.login.errors.passwordShort')
    .refine(isPasswordWithinByteLimit, 'auth.login.errors.passwordBytes'),
})
type Values = z.infer<typeof signInSchema>

function captureRegistrationToken(isRegisterRoute: boolean): string | null {
  const fromHash = readProofTokenFromHash(window.location.hash)
  if (window.location.hash && (isRegisterRoute || fromHash)) clearProofHashFromUrl()
  return fromHash
}

export function LoginPage() {
  const { t } = useTranslation()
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
  const [mfaPending, setMfaPending] = useState<MfaPendingSignIn | null>(() => getPendingSignIn())
  const [mfaCompleted, setMfaCompleted] = useState(false)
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
  const errorText = (message?: string): string | undefined => message ? String(t(message as never)) : undefined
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
  if (user && !mfaPending && !mfaCompleted) return <Navigate to={redirectTo} replace />
  if (mfaPending) {
    return (
      <AuthSplitLayout>
        <SignInMfaStep
          pending={mfaPending}
          onVerified={(options) => {
            clearPendingSignIn()
            setMfaCompleted(true)
            setMfaPending(null)
            navigate(options?.openSecurity ? '/?settings=security' : redirectTo, { replace: true })
          }}
          onCancel={() => {
            form.resetField('password', { defaultValue: '' })
            clearPendingSignIn()
            setMfaPending(null)
            setError('')
            setMessage('')
          }}
        />
      </AuthSplitLayout>
    )
  }

  async function submit(values: Values) {
    setError(''); setMessage('')
    try {
      if (isCreating) {
        if (waiting || invalidLink) return
        if (needsCode && !joinCode.trim()) {
          setError(t('auth.login.errors.enterJoinCode'))
          return
        }
        const admission: RegistrationAdmission = inviteToken
          ? { kind: 'invite', token: inviteToken }
          : needsCode ? { kind: 'joinCode', code: joinCode.trim() } : { kind: 'open' }
        if (sendLink) {
          if (isProd) await apiRequest(ApiRoute.auth.registrationEmail, { method: HttpMethod.Post, data: { email: values.email, admission } }, false)
          setMessage(t('auth.login.errors.emailSent'))
          return
        }
        const created = await signUp(values.email, values.password, values.name.trim(), { admission, emailProofToken })
        if (created) {
          if (inviteToken && isProd) clearPendingInviteToken()
          navigate(inviteToken && isProd ? '/' : redirectTo, { replace: true })
        }
        else { setIsCreating(false); setMessage(t('auth.login.errors.accountReady')) }
      } else {
        await signIn(values.email, values.password)
        navigate(redirectTo, { replace: true })
      }
    } catch (cause) {
      if (isMfaChallengeError(cause)) {
        form.resetField('password', { defaultValue: '' })
        setPendingSignIn(cause.pending)
        setMfaPending(cause.pending)
        setError('')
        setMessage('')
        return
      }
      const limited = signInRateLimitMessage(cause)
      setError(limited ?? (cause instanceof Error ? friendlyAuthError(cause.message) : t(isCreating ? 'auth.login.errors.createFailed' : 'auth.login.errors.signInFailed')))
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
    catch (cause) { setError(cause instanceof Error ? cause.message : t('auth.login.errors.demoFailed')) }
  }

  return (
    <AuthSplitLayout>
          <div className="login-welcome">
            <h2>{inviteDetails ? t('auth.login.joinWorkspace', { name: inviteDetails.workspaceName }) : isCreating ? t('auth.login.createAccountTitle') : t('auth.login.welcomeBack')}</h2>
            <p>{inviteDetails ? t('auth.login.invitedBody', { inviter: inviteDetails.inviterName }) : isCreating ? (needsCode ? t('auth.login.inviteOnlyBody') : t('auth.login.createBody')) : t('auth.login.signInBody')}</p>
          </div>
          <ConnectionNotice before="sign-in" />
          {error && <div role="alert" className="login-alert">{error}</div>}
          {message && <div role="status" className="login-success">{message}</div>}
          {waiting && <p role="status">{t('auth.login.checking')}</p>}
          {invalidLink && <p role="alert">{t('auth.login.invalidLink')}</p>}
          {!waiting && !invalidLink && <form className="login-form" onSubmit={form.handleSubmit(submit)} noValidate>
            {needsCode && <Field className="login-field">
              <FieldLabel htmlFor="login-join-code">{t('auth.login.joinCodeLabel')}</FieldLabel>
              <Input id="login-join-code" value={joinCode} onChange={(event) => setJoinCode(event.target.value)} maxLength={64} autoComplete="off" />
              <p>{t('auth.login.joinCodeHint')}</p>
            </Field>}
            {isCreating && !sendLink && (
              <Field className="login-field" data-invalid={Boolean(errors.name) || undefined}>
                <FieldLabel htmlFor="login-name">{t('auth.login.yourName')}</FieldLabel>
                <Input
                  id="login-name"
                  {...form.register('name')}
                  autoComplete="name"
                  placeholder={t('auth.login.namePlaceholder')}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? 'login-name-error' : undefined}
                />
                {errors.name && <FieldError id="login-name-error">{errorText(errors.name.message)}</FieldError>}
              </Field>
            )}
            <Field className="login-field" data-invalid={Boolean(errors.email) || undefined}>
              <FieldLabel htmlFor="login-email">{t('auth.login.emailLabel')}</FieldLabel>
              <Input
                id="login-email"
                {...form.register('email')}
                type="email"
                autoComplete="email"
                placeholder={t('auth.login.emailPlaceholder')}
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? 'login-email-error' : undefined}
              />
              {inviteDetails && <p>{t('auth.login.invitationFor', { email: formatMaskedEmail(inviteDetails.maskedEmail) })}</p>}
              {errors.email && <FieldError id="login-email-error">{errorText(errors.email.message)}</FieldError>}
            </Field>
            {sendLink && <p>{t('auth.login.emailLinkNote')}</p>}
            {!sendLink && <Field className="login-field" data-invalid={Boolean(errors.password) || undefined}>
              <FieldLabel htmlFor="login-password">{t('auth.login.passwordLabel')}</FieldLabel>
              <Input
                id="login-password"
                {...form.register('password')}
                type="password"
                autoComplete={isCreating ? 'new-password' : 'current-password'}
                placeholder={isCreating ? t('auth.login.passwordNewPlaceholder') : t('auth.login.passwordPlaceholder')}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? 'login-password-error' : undefined}
              />
              {errors.password && <FieldError id="login-password-error">{errorText(errors.password.message)}</FieldError>}
            </Field>}
            {!isCreating && <button type="button" className="forgot-link" onClick={() => navigate('/forgot-password', { state: { email: form.getValues('email').trim() } })}>{t('auth.login.forgot')}</button>}
            <Button type="submit" className="login-submit" disabled={isSubmitting}>{isSubmitting ? t('auth.login.submitting') : isCreating ? (sendLink ? t('auth.login.sendLink') : needsCode || inviteToken ? t('auth.login.createAndJoin') : t('auth.login.createAccount')) : t('auth.login.signIn')}<ArrowRight size={15} /></Button>
          </form>}
          {!waiting && !invalidLink && !isCreating && (
            <div className="mfa-auth-links">
              <Link className="mfa-link-btn" to="/mfa-help">{t('auth.mfa.cantUseAuthenticator')}</Link>
            </div>
          )}
          {!waiting && !invalidLink && needsCode && <>
            <button type="button" className="forgot-link" aria-expanded={showAccessHelp} onClick={() => setShowAccessHelp((shown) => !shown)}>{t('auth.login.noLink')}</button>
            {showAccessHelp && <p>{t('auth.login.helpBody')}</p>}
          </>}
          {isCreating && openRegistration && !inviteToken && !emailProofToken && <p className="login-help">{t('auth.login.haveCode')}</p>}
          <p className="login-help">{t('auth.login.connectingPrefix')}<Link to="/help/api">{t('auth.login.apiGuide')}</Link></p>
          {maintenance.data?.enabled && (
            <p className="demo-hint" role="status">
              {t('auth.login.maintenanceHint', { name: BRAND.name })}
            </p>
          )}
          <div className="login-switch">{isCreating ? t('auth.login.alreadyHave') : t('auth.login.newTo', { name: BRAND.name })} <button type="button" onClick={switchMode}>{isCreating ? t('auth.login.signIn') : t('auth.login.createAccountLink')}</button></div>
          {!isProd && <><div className="login-divider"><span>{t('auth.login.or')}</span></div><Button variant="outline" className="demo-button" onClick={() => void continueAsDemo()}><Fingerprint size={15} /> {t('auth.login.demo')}</Button><p className="demo-hint"><LockKeyhole size={12} /> {t('auth.login.mockHint')}</p></>}
          {isProd && !isUnencryptedPage() && <p className="demo-hint"><LockKeyhole size={12} /> {t('auth.login.secureHint', { name: BRAND.name })}</p>}
    </AuthSplitLayout>
  )
}

/** Reword Supabase Auth errors that don't tell people what to do next. */
function friendlyAuthError(message: string) {
  if (message === 'User already registered') return i18n.t('auth.login.errors.alreadyRegistered')
  if (message === 'Invalid login credentials') return i18n.t('auth.login.errors.invalidCredentials')
  if (/password/i.test(message) && /72\s+characters/i.test(message)) return i18n.t('auth.login.errors.passwordBytes')
  return message
}
