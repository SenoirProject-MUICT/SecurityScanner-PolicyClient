import { ConnectionNotice } from '@/components/connection-notice'
import { setupNoAnswer } from '@/libs/setup/install'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/libs/api/client'
import { useAuthMutations } from '@/libs/auth/hooks'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH, PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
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
      if (status === 401) { setDifferentAccount(true); setTab('signin'); setLine({ tone: 'danger', text: 'Your session ended. Sign in again.' }); return }
      if (status === 429) { setPausedUntil(deadlineIn((cause as ApiError).retryAfterSeconds ?? FALLBACK_PAUSE_SECONDS)); return }
      setLine({ tone: 'danger', text: setupNoAnswer })
    }
  }

  function validate() {
    const next: typeof errors = {}
    if (tab === 'create') {
      if (!fields.name.trim()) next.name = 'Enter your name.'
      else if (fields.name.trim().length > 60) next.name = 'Use 60 characters or fewer.'
    }
    if (!EMAIL.test(fields.email.trim())) next.email = 'Enter a valid email address.'
    if (tab === 'create') {
      if (fields.password.length < MIN_PASSWORD_LENGTH) next.password = 'Use at least 8 characters.'
      else if (!isPasswordWithinByteLimit(fields.password)) next.password = PASSWORD_BYTE_LIMIT_MESSAGE
    } else if (!fields.password) next.password = 'Enter your password.'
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
          setLine({ tone: 'success', text: 'Your account is ready. Check your email to confirm it, then sign in here to finish setup.' })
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
      setLine({ tone: 'danger', text: setupAuthError(cause, tab === 'create' ? 'Could not create your account. Please try again.' : 'Could not sign in. Please try again.') })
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

  const buttonLabel = busy ? 'Claiming ownership…' : paused ? `Try again in ${formatCountdown(seconds)}` : null
  return <>
    <button type="button" className="setup-back" onClick={onBack}><ArrowLeft className="size-3.5" aria-hidden="true" />Setup code</button>
    <header className="setup-head">
      <h1 ref={heading} tabIndex={-1}>Choose the owner account</h1>
      <p>This account becomes the platform owner of this install.</p>
    </header>
    <ConnectionNotice before="owner" />
    {isLoading ? <p className="setup-hint" role="status">Checking your session…</p> : signedIn && user ? <div className="setup-stack">
      <div className="setup-acct"><span className="setup-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span><span><strong>{user.name}</strong><span>{user.email}</span></span></div>
      {line && <Message {...line} />}
      <Commitment />
      <Button type="button" className="setup-btn primary block" aria-busy={busy || undefined} aria-disabled={paused || undefined} onClick={() => void continueAsSelf()}>{buttonLabel ?? `Continue as ${user.name}`}</Button>
      <Button type="button" variant="outline" className="setup-btn block" disabled={busy} onClick={() => void switchAccount()}>Use a different account</Button>
    </div> : <form className="setup-stack" noValidate onSubmit={(event) => void submit(event)}>
      {hasAccounts && <p className="setup-message"><b>Already use Zentra?</b>Your workspaces, policies and members stay exactly as they are. Becoming owner only adds a role.</p>}
      <div className="setup-seg" role="tablist" aria-label="Account">
        {(['create', 'signin'] as const).map((id) => <button key={id} type="button" role="tab" id={`setup-tab-${id}`} aria-selected={tab === id} aria-controls="setup-account-panel" tabIndex={tab === id ? 0 : -1} onClick={() => { setTab(id); setErrors({}); setLine(null) }}>{id === 'create' ? 'Create account' : 'Sign in'}</button>)}
      </div>
      <div id="setup-account-panel" role="tabpanel" aria-labelledby={`setup-tab-${tab}`} className="setup-stack">
        {line && <Message {...line} />}
        {tab === 'create' && <Field id="setup-name" label="Your name" error={errors.name}><Input id="setup-name" className="setup-input" autoComplete="name" placeholder="Alex Morgan" value={fields.name} aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? 'setup-name-error' : undefined} onChange={(event) => set('name')(event.target.value)} /></Field>}
        <Field id="setup-email" label="Email address" error={errors.email}><Input id="setup-email" type="email" className="setup-input" autoComplete="email" placeholder="you@company.com" value={fields.email} aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? 'setup-email-error' : undefined} onChange={(event) => set('email')(event.target.value)} /></Field>
        <Field id="setup-password" label="Password" error={errors.password}><Input id="setup-password" type="password" className="setup-input" autoComplete={tab === 'create' ? 'new-password' : 'current-password'} placeholder={tab === 'create' ? 'At least 8 characters' : 'Your password'} value={fields.password} aria-invalid={errors.password ? true : undefined} aria-describedby={errors.password ? 'setup-password-error' : undefined} onChange={(event) => set('password')(event.target.value)} /></Field>
      </div>
      <Commitment />
      <Button type="submit" className="setup-btn primary block" aria-busy={busy || undefined} aria-disabled={paused || undefined}>{buttonLabel ?? (tab === 'create' ? 'Create account and continue' : 'Sign in and continue')}</Button>
    </form>}
  </>
}

function Commitment() {
  return <p className="setup-hint">Continuing makes this account the platform owner. Only someone with server access can undo it.</p>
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
