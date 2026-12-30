import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { user, isLoading: authLoading } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [captured, setCaptured] = useState<{ token: string | null; version: number; hash: string }>(() => ({
    token: captureConfirmToken(),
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
    const nextToken = readProofTokenFromHash(location.hash)
    if (nextToken) setPendingConfirmToken(nextToken)
    else clearPendingConfirmToken()
    clearProofHashFromUrl()
    // Wait until auth resolves so clearing the hash never cancels the signed-out redirect to /login.
    if (authLoading) return
    if (!user && nextToken) {
      navigate('/login', { replace: true, state: { from: '/confirm-email' } })
    } else {
      navigate(`${location.pathname}${location.search}`, { replace: true })
    }
  }, [authLoading, user, location.hash, location.pathname, location.search, navigate])

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash) {
        const rawHash = window.location.hash
        const nextToken = captureConfirmToken()
        setCaptured((current) => ({ token: nextToken, version: current.version + 1, hash: rawHash }))
        navigate(`${location.pathname}${location.search}`, { replace: true })
      }
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [location.pathname, location.search, navigate])

  return <ConfirmEmailInner key={captured.version} token={captured.token} />
}

function ConfirmEmailInner({ token }: { token: string | null }) {
  const { t } = useTranslation()
  const { user, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // Token lives strictly in memory — never in localStorage, sessionStorage, logs, or query cache.
  const [outcome, setOutcome] = useState<ConfirmOutcome>(() => (token ? { kind: 'ready' } : { kind: 'dead' }))
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)

  const showLoading = useLoadingIndicator(authLoading)
  useEffect(() => {
    if (!authLoading && !showLoading) headingRef.current?.focus()
  }, [authLoading, outcome.kind, showLoading])

  async function handleConfirm() {
    if (!token || confirming) return
    const initialUserId = user?.id ?? null
    setConfirming(true)
    setError('')
    try {
      const result = await authService.completeEmailConfirmation(token)
      clearPendingConfirmToken()
      if (result.emailVerified) {
        // Apply the confirmed flag to the matching active user when the post-confirm refresh fails;
        // never restore a signed-out user or overwrite a different account.
        const active = useAuthStore.getState().user
        if (active && initialUserId && active.id === initialUserId && active.emailVerified !== true) {
          useAuthStore.setState({ user: { ...active, emailVerified: true } })
        }
        void queryClient.invalidateQueries({ queryKey: authQueryKeys.current() })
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
      setError(meta.message || t('auth.confirm.error'))
    } finally {
      setConfirming(false)
    }
  }

  function dismissTo(path: string) {
    clearPendingConfirmToken()
    navigate(path, { replace: true })
  }

  if (authLoading || showLoading) {
    return (
      <AuthSplitLayout footer="">
        <LoadingStatus visible={showLoading} className="invite-page-skeleton" label={t('auth.confirm.checking')}>
          <Skeleton className="h-7 w-56 max-w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-10 w-full mt-2" />
        </LoadingStatus>
      </AuthSplitLayout>
    )
  }

  if (!user && token && outcome.kind === 'ready' && !confirming) {
    return <Navigate to="/login" replace state={{ from: '/confirm-email' }} />
  }

  if (outcome.kind === 'email-off') {
    return (
      <AuthSplitLayout footer="">
        <div className="recovery-state">
          <StateView
            kind="not-found"
            illustration={<LostPageIllustration />}
            title={t('auth.confirm.deadTitle')}
            description={t('auth.confirm.emailOffDesc')}
            headingRef={headingRef}
            action={{ label: t('auth.confirm.openAccount'), onClick: () => dismissTo('/?settings=account') }}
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
            title={t('auth.confirm.doneTitle')}
            description={user
              ? t('auth.confirm.doneDescUser', { email: user.email })
              : t('auth.confirm.doneDesc')}
            headingRef={headingRef}
            action={{ label: user ? t('auth.confirm.openZentra') : t('auth.confirm.signIn'), onClick: () => dismissTo(user ? '/' : '/login') }}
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
            title={t('auth.confirm.deadTitle')}
            description={t('auth.confirm.deadDesc')}
            headingRef={headingRef}
            action={{ label: t('auth.confirm.openAccount'), onClick: () => dismissTo(user ? '/?settings=account' : '/login') }}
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
          title={t('auth.confirm.confirmTitle')}
          description={t('auth.confirm.confirmDesc', { email: user.email })}
          headingRef={headingRef}
          action={{
            label: confirming ? t('auth.confirm.confirming') : t('auth.confirm.confirm'),
            busy: confirming,
            onClick: () => void handleConfirm(),
          }}
          secondaryAction={{
            label: t('auth.confirm.notNow'),
            disabled: confirming,
            onClick: () => dismissTo('/'),
          }}
        />
      </div>
    </AuthSplitLayout>
  )
}
