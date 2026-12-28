import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { CheckCircle2, MailCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { FeatureStatusRow } from '@/components/settings/feature-status-row'
import { authService, type AuthUser } from '@/libs/auth'
import { useAuthCapabilities } from '@/libs/auth/hooks'
import {
  formatCooldown,
  getApiErrorMeta,
  nextCooldownWindow,
  rateLimitWaitText,
} from '@/libs/auth/account-proofs'
import { emailStatusTips, getProviderSpec, type EmailUnavailableReason } from '@/libs/platform/email'
import { usePlatformEmail, usePlatformRole } from '@/libs/platform/hooks'
import '@/components/settings/settings-button.css'
import '@/pages/forgot-password/recovery.css'

export function EmailRow({ user }: { user: AuthUser }) {
  const navigate = useNavigate()
  const location = useLocation()
  const platformRole = usePlatformRole()
  const isPlatformOwner = platformRole.isPlatformOwner
  const emailUnknown = user.emailVerified === undefined
  const emailQuery = usePlatformEmail(isPlatformOwner && user.emailVerified === false)
  const capabilitiesQuery = useAuthCapabilities(!isPlatformOwner && user.emailVerified === false)

  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const [cooldownEnd, setCooldownEnd] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [error, setError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const [serverUnavailable, setServerUnavailable] = useState(false)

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

  if (user.emailVerified === true) {
    return (
      <SettingsRow rowId="email" label="Email" help="Confirmed for password resets.">
        <div>
          <p className="account-email-value">{user.email}</p>
          <p className="account-email-meta is-confirmed">
            <CheckCircle2 aria-hidden="true" strokeWidth={2} />
            <span>Confirmed</span>
          </p>
        </div>
      </SettingsRow>
    )
  }

  if (emailUnknown) {
    return (
      <SettingsRow rowId="email" label="Email" help="Confirm it so you can reset your password.">
        <p className="account-email-value">{user.email}</p>
      </SettingsRow>
    )
  }

  const emailSettings = emailQuery.data
  const ownerFailing = isPlatformOwner && Boolean(emailSettings?.failing)
  const linkState = isPlatformOwner
    ? emailSettings?.emailLinkState
    : capabilitiesQuery.data?.emailLinkState
  const checkingStatus = isPlatformOwner
    ? emailQuery.isLoading
    : capabilitiesQuery.isLoading
  const stateUnavailable = linkState !== undefined && linkState !== 'available'
  const unavailable = ownerFailing || stateUnavailable || serverUnavailable

  const unavailableReason: EmailUnavailableReason = linkState === 'https_required'
    ? 'https_required'
    : ownerFailing
      ? 'failing'
      : 'off'

  const serviceName = emailSettings?.failing
    ? getProviderSpec(emailSettings.failing.provider).name
    : undefined

  const tips = emailStatusTips(unavailableReason, isPlatformOwner ? 'owner' : 'member', serviceName)
  const ownerLinkLabel = unavailableReason === 'https_required'
    ? 'See how to set up HTTPS'
    : unavailableReason === 'failing'
      ? 'Check email settings'
      : 'Connect email'

  function openEmailSettings() {
    const next = new URLSearchParams(location.search)
    next.set('settings', 'admin-email')
    navigate(`${location.pathname}?${next.toString()}`, { replace: true })
  }

  async function handleSend() {
    if (sending || remainingSeconds > 0) return
    setSending(true)
    setError('')
    try {
      await authService.requestEmailConfirmation()
      const window = nextCooldownWindow()
      setSent(true)
      setNowMs(window.now)
      setCooldownEnd(window.end)
      setAnnouncement('A new confirmation email was sent.')
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.code === 'email_unavailable' || meta.status === 409) {
        setServerUnavailable(true)
        return
      }
      if (meta.code === 'rate_limited' || meta.status === 429) {
        setError(rateLimitWaitText(meta.retryAfterSeconds))
        return
      }
      setError(meta.message || 'Couldn’t send the confirmation email. Try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <SettingsRow rowId="email" label="Email" help="Confirm it so you can reset your password.">
      <div>
        <p className="account-email-value">{user.email}</p>
        <span className="sr-only" role="status">{announcement}</span>
        {checkingStatus && !serverUnavailable ? (
          <div className="account-email-status-block" aria-busy="true">
            <span className="sr-only">Checking email status</span>
            <Skeleton className="h-4 w-40" />
          </div>
        ) : unavailable ? (
          <div className="account-email-status-block">
            <ul className="fsr-list">
              <FeatureStatusRow
                icon={<MailCheck strokeWidth={1.75} />}
                name="Confirmation emails"
                status={ownerFailing ? 'cant-send' : 'cant-use'}
                tip={tips.confirmations}
              />
            </ul>
            {isPlatformOwner && (
              <button type="button" className="account-email-inline-link" onClick={openEmailSettings}>
                {ownerLinkLabel}
              </button>
            )}
          </div>
        ) : (
          <>
            <p className="account-email-meta">
              {sent
                ? 'We sent you a link. It works once, for 30 minutes. Check the spam folder too.'
                : 'Not confirmed yet'}
            </p>
            {error && <p role="alert" className="settings-field-error mt-1.5">{error}</p>}
            <div className="account-email-actions">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="settings-button settings-button-secondary settings-button-sm"
                disabled={sending || remainingSeconds > 0}
                onClick={() => void handleSend()}
              >
                {remainingSeconds > 0
                  ? `Send again in ${formatCooldown(remainingSeconds)}`
                  : sending
                    ? 'Sending…'
                    : sent
                      ? 'Send again'
                      : 'Send confirmation email'}
              </Button>
            </div>
          </>
        )}
      </div>
    </SettingsRow>
  )
}
