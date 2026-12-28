import { useEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { StateView } from '@/components/state-view/state-view'
import { CaughtUpIllustration } from '@/components/illustrations/caught-up-illustration'
import { LostPageIllustration } from '@/components/illustrations/lost-page-illustration'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { authService } from '@/libs/auth'
import { authQueryKeys } from '@/libs/auth/query-keys'
import {
  clearPendingConfirmToken,
  clearProofHashFromUrl,
  getApiErrorMeta,
  installNoReferrerMeta,
  rateLimitWaitText,
  readPendingConfirmToken,
  readProofTokenFromHash,
  setPendingConfirmToken,
} from '@/libs/auth/account-proofs'
import { useAuth, useAuthStore } from '@/stores/auth-store'
import '@/pages/forgot-password/recovery.css'

type ConfirmOutcome =
  | { kind: 'ready' }
  | { kind: 'done' }
  | { kind: 'dead' }
  | { kind: 'email-off' }

function captureConfirmToken(): string | null {
  const fromHash = readProofTokenFromHash(window.location.hash)
  if (fromHash) {
    setPendingConfirmToken(fromHash)
    clearProofHashFromUrl()
    return fromHash
  }
  if (window.location.hash) {
    clearProofHashFromUrl()
    clearPendingConfirmToken()
    return null
  }
  return readPendingConfirmToken()
}

export function ConfirmEmailPage() {
  const location = useLocation()
  const [hashVersion, setHashVersion] = useState(0)

  useEffect(() => installNoReferrerMeta(), [])

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash) setHashVersion((version) => version + 1)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  return <ConfirmEmailInner key={`${location.key}:${hashVersion}`} />
}

function ConfirmEmailInner() {
  const { user, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // Token lives strictly in memory — never in localStorage, sessionStorage, logs, or query cache.
  const [token] = useState<string | null>(() => captureConfirmToken())
  const [outcome, setOutcome] = useState<ConfirmOutcome>(() => (token ? { kind: 'ready' } : { kind: 'dead' }))
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!authLoading) headingRef.current?.focus()
  }, [authLoading, outcome.kind])

  async function handleConfirm() {
    if (!token || confirming) return
    setConfirming(true)
    setError('')
    try {
      const result = await authService.completeEmailConfirmation(token)
      clearPendingConfirmToken()
      if (result.emailVerified && user) {
        useAuthStore.setState({ user: { ...user, emailVerified: true } })
        await queryClient.invalidateQueries({ queryKey: authQueryKeys.current() })
      }
      setOutcome({ kind: 'done' })
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.code === 'email_unavailable' || meta.status === 409) {
        clearPendingConfirmToken()
        setOutcome({ kind: 'email-off' })
        return
      }
      if (meta.code === 'confirmation_unavailable' || meta.status === 404 || meta.status === 422) {
        clearPendingConfirmToken()
        setOutcome({ kind: 'dead' })
        return
      }
      if (meta.code === 'rate_limited' || meta.status === 429) {
        setError(rateLimitWaitText(meta.retryAfterSeconds))
        return
      }
      setError(meta.message || 'Couldn’t confirm your address. Check your connection and try again.')
    } finally {
      setConfirming(false)
    }
  }

  function dismissTo(path: string) {
    clearPendingConfirmToken()
    navigate(path, { replace: true })
  }

  if (authLoading) {
    return (
      <AuthSplitLayout footer="">
        <LoadingStatus className="invite-page-skeleton" label="Checking session">
          <Skeleton className="h-7 w-56 max-w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-10 w-full mt-2" />
        </LoadingStatus>
      </AuthSplitLayout>
    )
  }

  if (!user && token) {
    return <Navigate to="/login" replace state={{ from: '/confirm-email' }} />
  }

  if (outcome.kind === 'email-off') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="not-found"
            illustration={<LostPageIllustration />}
            title="This link doesn’t work"
            description="Email isn’t connected right now, so this can’t be confirmed."
            headingRef={headingRef}
            action={{ label: 'Open account settings', onClick: () => dismissTo('/?settings=account') }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (outcome.kind === 'dead' || !user) {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="not-found"
            illustration={<LostPageIllustration />}
            title="This link doesn’t work"
            description="It works once, for 30 minutes, and only for the account that asked for it. You can send a new one in Settings, under Account."
            headingRef={headingRef}
            action={{ label: 'Open account settings', onClick: () => dismissTo(user ? '/?settings=account' : '/login') }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  if (outcome.kind === 'done') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="done"
            illustration={<CaughtUpIllustration />}
            title="Your email address is confirmed"
            description={`If you forget your password, you can now get a reset link at ${user.email}.`}
            headingRef={headingRef}
            action={{ label: 'Open Zentra', onClick: () => dismissTo('/') }}
          />
        </div>
      </AuthSplitLayout>
    )
  }

  return (
    <AuthSplitLayout footer="">
      <div className="recovery-state">
        {error && <div role="alert" className="login-alert recovery-state-alert">{error}</div>}
        <StateView
          kind="done"
          illustration={<WaitingIllustration />}
          title="Confirm your email address?"
          description={`You’re signed in as ${user.email}. Confirming shows that this address is yours.`}
          headingRef={headingRef}
          action={{
            label: confirming ? 'Confirming…' : 'Confirm address',
            busy: confirming,
            onClick: () => void handleConfirm(),
          }}
          secondaryAction={{
            label: 'Not now',
            disabled: confirming,
            onClick: () => dismissTo('/'),
          }}
        />
      </div>
    </AuthSplitLayout>
  )
}
