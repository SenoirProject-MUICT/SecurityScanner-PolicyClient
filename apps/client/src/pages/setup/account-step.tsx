import { ConnectionNotice } from '@/components/connection-notice'
import { isCompanyServer } from '@/libs/setup/install'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/libs/api/client'
import { useAuthMutations } from '@/libs/auth/hooks'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH } from '@/libs/auth/password'
import type { AuthUser } from '@/libs/auth'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useClaimPlatformOwner, useCreateSetupOwner } from '@/libs/setup/hooks'
import { useAuth } from '@/stores/auth-store'
import { setupAuthError } from './auth-messages'
import { deadlineIn, formatCountdown, useCountdown, type Deadline } from './use-countdown'

type Tab = 'create' | 'signin'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const FALLBACK_PAUSE_SECONDS = 15 * 60

type AccountStepProps = {
  code: string
  hasAccounts: boolean
  onBack: () => void
  /** The claim worked. */
  onClaimed: () => void
  /** 400 at the claim: the code was replaced meanwhile. */
  onCodeChanged: (email: string) => void
  /** 404 at the claim: setup finished (or was lost in a race). */
  onGone: () => void
}

export function AccountStep({ code, hasAccounts, onBack, onClaimed, onCodeChanged, onGone }: AccountStepProps) {
  const { t } = useTranslation()
  const { user, isLoading } = useAuth()
  const { signIn, signUp, signOut } = useAuthMutations()
  const claim = useClaimPlatformOwner()
  const createOwner = useCreateSetupOwner()
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const heading = useRef<HTMLHeadingElement>(null)
  const [tab, setTab] = useState<Tab>(hasAccounts ? 'signin' : 'create')
  const [differentAccount, setDifferentAccount] = useState(false)
  const [fields, setFields] = useState({ name: '', email: '', password: '' })
  const [errors, setErrors] = useState<Partial<Record<'name' | 'email' | 'password', string>>>({})
  const [line, setLine] = useState<{ tone: 'danger' | 'success'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [pausedUntil, setPausedUntil] = useState<Deadline | null>(null)
  const seconds = useCountdown(pausedUntil)
  const paused = pausedUntil !== null && seconds > 0
  const errorText = (message?: string): string | undefined => message ? String(t(message as never)) : undefined

  useEffect(() => { heading.current?.focus() }, [])

  const signedIn = Boolean(user) && !differentAccount
  const set = (key: keyof typeof fields) => (value: string) => { setFields((current) => ({ ...current, [key]: value })); setErrors((current) => ({ ...current, [key]: undefined })) }

  async function claimNow(account: Pick<AuthUser, 'id' | 'email'>) {
    try {
      await claim.mutateAsync({ code, userId: account.id })
      onClaimed()
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 0
      if (status === 400) return onCodeChanged(account.email)
      if (status === 404) return onGone()
      if (status === 401) { setDifferentAccount(true); setTab('signin'); setLine({ tone: 'danger', text: t('setup.account.sessionEnded') }); return }
      if (status === 429) { setPausedUntil(deadlineIn((cause as ApiError).retryAfterSeconds ?? FALLBACK_PAUSE_SECONDS)); return }
      setLine({ tone: 'danger', text: t(isCompanyServer ? 'setup.lib.noAnswerCompany' : 'setup.lib.noAnswerTerminal') })
    }
  }

  function validate() {
    const next: typeof errors = {}
    if (tab === 'create') {
      if (!fields.name.trim()) next.name = 'setup.account.errors.enterName'
      else if (fields.name.trim().length > 60) next.name = 'setup.account.errors.nameTooLong'
    }
    if (!EMAIL.test(fields.email.trim())) next.email = 'setup.account.errors.validEmail'
    if (tab === 'create') {
      if (fields.password.length < MIN_PASSWORD_LENGTH) next.password = 'setup.account.errors.passwordShort'
      else if (!isPasswordWithinByteLimit(fields.password)) next.password = 'auth.login.errors.passwordBytes'
    } else if (!fields.password) next.password = 'setup.account.errors.enterPassword'
    setErrors(next)
    return Object.keys(next).length === 0
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || paused) return
    setLine(null)
    if (!validate()) return
    setBusy(true)
    try {
      const email = fields.email.trim()
      if (tab === 'create') {
        if (isProd) {
          await createOwner.mutateAsync({ code, email, password: fields.password, name: fields.name.trim() })
          onClaimed()
          return
        }
        const created = await signUp(email, fields.password, fields.name.trim())
        if (!created) {
          // Email confirmation is on: the account exists, but the person must confirm before signing in.
          setTab('signin'); setFields((current) => ({ ...current, password: '' }))
          setLine({ tone: 'success', text: t('setup.account.accountReady') })
          return
        }
        await claimNow(created)
      } else {
        await claimNow(await signIn(email, fields.password))
      }
    } catch (cause) {
      if (isProd && tab === 'create' && cause instanceof ApiError) {
        if (cause.code === 'setup_code_invalid') return onCodeChanged(fields.email.trim())
        if (cause.status === 404) return onGone()
      }
      setLine({ tone: 'danger', text: setupAuthError(cause, tab === 'create' ? t('setup.account.createFailed') : t('setup.account.signInFailed')) })
    } finally { setBusy(false) }
  }

  async function continueAsSelf() {
    if (!user || busy || paused) return
    setLine(null); setBusy(true)
    try { await claimNow(user) } finally { setBusy(false) }
  }

  async function switchAccount() {
    setBusy(true)
    try { await signOut(); setDifferentAccount(true); setTab(hasAccounts ? 'signin' : 'create') } finally { setBusy(false) }
  }

  const buttonLabel = busy ? t('setup.account.claiming') : paused ? t('setup.code.tryIn', { time: formatCountdown(seconds) }) : null
  return <>
    <button type="button" className="setup-back" onClick={onBack}><ArrowLeft className="size-3.5" aria-hidden="true" />{t('setup.account.back')}</button>
    <header className="setup-head">
      <h1 ref={heading} tabIndex={-1}>{t('setup.account.title')}</h1>
      <p>{t('setup.account.lede')}</p>
    </header>
    <ConnectionNotice before="owner" />
    {isLoading ? <p className="setup-hint" role="status">{t('setup.account.checkingSession')}</p> : signedIn && user ? <div className="setup-stack">
      <div className="setup-acct"><span className="setup-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span><span><strong>{user.name}</strong><span>{user.email}</span></span></div>
      {line && <Message {...line} />}
      <Commitment />
      <Button type="button" className="setup-btn primary block" aria-busy={busy || undefined} aria-disabled={paused || undefined} onClick={() => void continueAsSelf()}>{buttonLabel ?? t('setup.account.continueAs', { name: user.name })}</Button>
      <Button type="button" variant="outline" className="setup-btn block" disabled={busy} onClick={() => void switchAccount()}>{t('setup.account.different')}</Button>
    </div> : <form className="setup-stack" noValidate onSubmit={(event) => void submit(event)}>
      {hasAccounts && <p className="setup-message"><b>{t('setup.account.alreadyTitle')}</b>{t('setup.account.alreadyBody')}</p>}
      <div className="setup-seg" role="tablist" aria-label={t('shell.account')}>
        {(['create', 'signin'] as const).map((id) => <button key={id} type="button" role="tab" id={`setup-tab-${id}`} aria-selected={tab === id} aria-controls="setup-account-panel" tabIndex={tab === id ? 0 : -1} onClick={() => { setTab(id); setErrors({}); setLine(null) }}>{id === 'create' ? t('setup.account.tabCreate') : t('setup.account.tabSignIn')}</button>)}
      </div>
      <div id="setup-account-panel" role="tabpanel" aria-labelledby={`setup-tab-${tab}`} className="setup-stack">
        {line && <Message {...line} />}
        {tab === 'create' && <Field id="setup-name" label={t('setup.account.name')} error={errorText(errors.name)}><Input id="setup-name" className="setup-input" autoComplete="name" placeholder={t('setup.account.namePlaceholder')} value={fields.name} aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? 'setup-name-error' : undefined} onChange={(event) => set('name')(event.target.value)} /></Field>}
        <Field id="setup-email" label={t('setup.account.email')} error={errorText(errors.email)}><Input id="setup-email" type="email" className="setup-input" autoComplete="email" placeholder={t('setup.account.emailPlaceholder')} value={fields.email} aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? 'setup-email-error' : undefined} onChange={(event) => set('email')(event.target.value)} /></Field>
        <Field id="setup-password" label={t('setup.account.password')} error={errorText(errors.password)}><Input id="setup-password" type="password" className="setup-input" autoComplete={tab === 'create' ? 'new-password' : 'current-password'} placeholder={tab === 'create' ? t('setup.account.passwordNewPlaceholder') : t('setup.account.passwordPlaceholder')} value={fields.password} aria-invalid={errors.password ? true : undefined} aria-describedby={errors.password ? 'setup-password-error' : undefined} onChange={(event) => set('password')(event.target.value)} /></Field>
      </div>
      <Commitment />
      <Button type="submit" className="setup-btn primary block" aria-busy={busy || undefined} aria-disabled={paused || undefined}>{buttonLabel ?? (tab === 'create' ? t('setup.account.createContinue') : t('setup.account.signInContinue'))}</Button>
    </form>}
  </>
}

function Commitment() {
  const { t } = useTranslation()
  return <p className="setup-hint">{t('setup.account.commitment')}</p>
}

function Message({ tone, text }: { tone: 'danger' | 'success'; text: string }) {
  return <p className={`setup-message solo setup-tone-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>{text}</p>
}

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: React.ReactNode }) {
  return <div className="setup-field">
    <label htmlFor={id}>{label}</label>
    {children}
    {error && <p id={`${id}-error`} className="setup-err">{error}</p>}
  </div>
}
