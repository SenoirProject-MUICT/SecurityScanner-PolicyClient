import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ArrowRight, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { getApiErrorMeta, rateLimitWaitText } from '@/libs/auth/account-proofs'
import { twoStepService } from '@/libs/two-step'
import {
  formatBangkokDateTime,
  normalizeBackupCode,
  normalizeTotpCode,
  setBackupSignInNotice,
} from '@/libs/two-step/format'
import type { MfaEnrollmentStart, MfaMethod, MfaPendingSignIn } from '@/libs/two-step/types'
import { QrSetupView } from './qr-setup-view'
import { BackupCodesPanel } from './backup-codes-panel'
import './two-step.css'

type SignInMfaStepProps = {
  pending: MfaPendingSignIn
  onVerified: (options?: { openSecurity?: boolean }) => void
  onCancel: () => void
}

export function SignInMfaStep({ pending, onVerified, onCancel }: SignInMfaStepProps) {
  if (pending.step === 'mfa_re_enroll') {
    return <MandatoryReEnrollStep pending={pending} onVerified={onVerified} onCancel={onCancel} />
  }
  return <ChallengeStep pending={pending} onVerified={onVerified} onCancel={onCancel} />
}

function ChallengeStep({ pending, onVerified, onCancel }: SignInMfaStepProps) {
  const { t } = useTranslation(['common', 'settings'])
  const [method, setMethod] = useState<MfaMethod>('totp')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [rateLimitedMessage, setRateLimitedMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [backupUsedRemaining, setBackupUsedRemaining] = useState<number | null>(null)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting || expired) return
    const cleaned = method === 'totp' ? normalizeTotpCode(code) : normalizeBackupCode(code)
    if ((method === 'totp' && cleaned.length !== 6) || (method === 'backup_code' && cleaned.length < 4)) {
      setError(method === 'totp' ? t('common:auth.mfa.errors.enterCode') : t('common:auth.mfa.errors.enterBackupCode'))
      return
    }
    setError('')
    setRateLimitedMessage('')
    setSubmitting(true)
    try {
      await twoStepService.verifyPendingSignIn(pending.pendingToken, cleaned, method)
      if (method === 'backup_code') {
        const remaining = await twoStepService.getStatus().then((status) => status.backupCodesRemaining).catch(() => null)
        setBackupSignInNotice(remaining)
        setBackupUsedRemaining(remaining ?? 0)
        return
      }
      onVerified()
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.status === 401 || meta.code === 'mfa_pending_invalid') {
        setExpired(true)
        setError(t('common:auth.mfa.errors.expired'))
        return
      }
      if (meta.status === 429 || meta.code === 'rate_limited') {
        setRateLimitedMessage(rateLimitWaitText(meta.retryAfterSeconds, t('common:auth.mfa.errors.rateLimited')))
        return
      }
      setError(method === 'backup_code' ? t('common:auth.mfa.errors.backupInvalid') : t('common:auth.mfa.errors.codeInvalid'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleCancel() {
    await twoStepService.cancelPendingSignIn(pending.pendingToken).catch(() => {})
    onCancel()
  }

  if (backupUsedRemaining !== null) {
    return (
      <div className="mfa-form">
        <div className="login-welcome">
          <span className="mfa-status">
            <CheckCircle2 aria-hidden="true" />
            {t('common:auth.mfa.backupUsedTitle')}
          </span>
          <h2>{t('common:auth.mfa.backupUsedHeading')}</h2>
          <p>{t('common:auth.mfa.backupUsedBody', { count: backupUsedRemaining })}</p>
        </div>
        <Button type="button" className="login-submit" onClick={() => onVerified({ openSecurity: true })}>
          {t('common:auth.mfa.replacePhone')}
          <ArrowRight size={15} />
        </Button>
        <div className="mfa-auth-links">
          <button type="button" className="mfa-link-btn" onClick={() => onVerified()}>
            {t('common:auth.mfa.continueLater')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="mfa-form">
      <div className="login-welcome">
        <h2>{method === 'totp' ? t('common:auth.mfa.challengeTitle') : t('common:auth.mfa.backupTitle')}</h2>
        <p>{method === 'totp' ? t('common:auth.mfa.challengeBody') : t('common:auth.mfa.backupBody')}</p>
        {pending.email && <p>{pending.email}</p>}
      </div>

      {(rateLimitedMessage || (expired && error)) && (
        <div role="alert" className="login-alert">
          {rateLimitedMessage || error}
        </div>
      )}

      {!expired ? (
        <form className="login-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <Field className="login-field" data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="mfa-signin-code">
              {method === 'totp' ? t('settings:twoStep.codeLabel') : t('common:auth.mfa.backupLabel')}
            </FieldLabel>
            <Input
              id="mfa-signin-code"
              className={method === 'totp' ? 'mfa-code-input' : 'mfa-mono'}
              inputMode={method === 'totp' ? 'numeric' : 'text'}
              autoComplete="one-time-code"
              maxLength={method === 'totp' ? 6 : 32}
              placeholder={method === 'totp' ? '000000' : 'XXXX-XXXX-XX'}
              value={code}
              autoFocus
              disabled={submitting}
              aria-invalid={Boolean(error)}
              onChange={(event) => {
                setError('')
                setCode(method === 'totp' ? normalizeTotpCode(event.target.value) : event.target.value.toUpperCase())
              }}
            />
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <Button type="submit" className="login-submit" disabled={submitting}>
            {submitting ? t('common:auth.mfa.verifying') : method === 'totp' ? t('common:auth.mfa.verify') : t('common:auth.mfa.signIn')}
            <ArrowRight size={15} />
          </Button>
        </form>
      ) : (
        <Button type="button" className="login-submit" onClick={() => void handleCancel()}>
          {t('common:auth.mfa.backToSignIn')}
        </Button>
      )}

      <div className="mfa-auth-links">
        {!expired && (
          <button
            type="button"
            className="mfa-link-btn"
            onClick={() => {
              setMethod((current) => (current === 'totp' ? 'backup_code' : 'totp'))
              setCode('')
              setError('')
              setRateLimitedMessage('')
            }}
          >
            {method === 'totp' ? t('common:auth.mfa.useBackupCode') : t('common:auth.mfa.useAuthenticator')}
          </button>
        )}
        <Link className="mfa-link-btn" to="/mfa-help">
          {method === 'totp' ? t('common:auth.mfa.cantUseAuthenticator') : t('common:auth.mfa.lostPhoneAndCodes')}
        </Link>
        {!expired && (
          <button type="button" className="mfa-link-btn" onClick={() => void handleCancel()}>
            {t('common:auth.mfa.cancelSignIn')}
          </button>
        )}
      </div>
    </div>
  )
}

// Reuse one enrollment-start request per pendingToken across StrictMode replays and rerenders.
const reEnrollStartPromises = new Map<string, Promise<MfaEnrollmentStart>>()

function getOrStartPendingReEnrollment(pendingToken: string): Promise<MfaEnrollmentStart> {
  const existing = reEnrollStartPromises.get(pendingToken)
  if (existing) return existing
  const promise = twoStepService.startPendingReEnrollment(pendingToken).catch((error) => {
    reEnrollStartPromises.delete(pendingToken)
    throw error
  })
  reEnrollStartPromises.set(pendingToken, promise)
  return promise
}

type ReEnrollLoadError = { kind: 'expired' } | { kind: 'failed'; message?: string }

function MandatoryReEnrollStep({ pending, onVerified, onCancel }: SignInMfaStepProps) {
  const { t, i18n } = useTranslation(['common', 'settings'])
  const [enrollment, setEnrollment] = useState<MfaEnrollmentStart | null>(null)
  const [loadErrorState, setLoadErrorState] = useState<ReEnrollLoadError | null>(null)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let active = true
    void getOrStartPendingReEnrollment(pending.pendingToken).then(
      (data) => { if (active) setEnrollment(data) },
      (cause) => {
        if (!active) return
        const meta = getApiErrorMeta(cause)
        setLoadErrorState(meta.status === 401 ? { kind: 'expired' } : { kind: 'failed', message: meta.message || undefined })
      },
    )
    return () => { active = false }
  }, [pending.pendingToken])

  const loadError = loadErrorState
    ? loadErrorState.kind === 'expired'
      ? t('common:auth.mfa.errors.expired')
      : (loadErrorState.message || t('common:auth.mfa.errors.setupStartFailed'))
    : ''

  async function handleConfirm(event: FormEvent) {
    event.preventDefault()
    if (!enrollment || submitting) return
    const cleaned = normalizeTotpCode(code)
    if (cleaned.length !== 6) {
      setCodeError(t('common:auth.mfa.errors.enterCode'))
      return
    }
    setCodeError('')
    setSubmitting(true)
    try {
      const result = await twoStepService.confirmPendingReEnrollment(pending.pendingToken, enrollment.enrollmentId, cleaned)
      reEnrollStartPromises.delete(pending.pendingToken)
      setBackupCodes(result.backupCodes)
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.status === 401 || meta.code === 'mfa_pending_invalid') {
        reEnrollStartPromises.delete(pending.pendingToken)
        setLoadErrorState({ kind: 'expired' })
        return
      }
      if (meta.status === 429 || meta.code === 'rate_limited') {
        setCodeError(rateLimitWaitText(meta.retryAfterSeconds, t('common:auth.mfa.errors.rateLimited')))
        return
      }
      setCodeError(t('common:auth.mfa.errors.codeInvalid'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSignOut() {
    reEnrollStartPromises.delete(pending.pendingToken)
    await twoStepService.cancelPendingSignIn(pending.pendingToken).catch(() => {})
    onCancel()
  }

  if (backupCodes) {
    return (
      <div className="mfa-form">
        <div className="login-welcome">
          <h2>{t('settings:twoStep.backup.title')}</h2>
        </div>
        <BackupCodesPanel
          codes={backupCodes}
          headingStatus={t('settings:twoStep.statusOnBanner')}
          acknowledged={saved}
          onAcknowledgedChange={setSaved}
          onDone={() => onVerified()}
          doneLabel={t('common:auth.mfa.openWorkspaces')}
          checkboxId="mfa-reenroll-saved"
        />
      </div>
    )
  }

  return (
    <div className="mfa-form">
      <div className="login-welcome">
        <h2>{t('common:auth.mfa.reEnrollTitle')}</h2>
        <p>{t('common:auth.mfa.reEnrollBody')}</p>
        {enrollment?.expiresAt && (
          <p>{t('common:auth.mfa.expiresAt', { time: formatBangkokDateTime(enrollment.expiresAt, i18n.language) })}</p>
        )}
      </div>

      {loadError && <div role="alert" className="login-alert">{loadError}</div>}

      {!enrollment && !loadError && (
        <div className="mfa-skeleton" aria-busy="true">
          <Skeleton style={{ height: 180, width: 180, justifySelf: 'center' }} />
          <Skeleton style={{ height: 40, width: '100%' }} />
        </div>
      )}

      {enrollment && !loadError && (
        <form className="login-form" onSubmit={(event) => void handleConfirm(event)} noValidate>
          <QrSetupView
            otpauthUri={enrollment.otpauthUri}
            secret={enrollment.secret}
            code={code}
            onCodeChange={(value) => { setCodeError(''); setCode(value) }}
            codeError={codeError}
            inputId="mfa-reenroll-code"
            disabled={submitting}
          />
          <Button type="submit" className="login-submit" disabled={submitting}>
            {submitting ? t('common:auth.mfa.verifying') : t('common:auth.mfa.verifyAndContinue')}
            <ArrowRight size={15} />
          </Button>
        </form>
      )}

      <div className="mfa-auth-links">
        <button type="button" className="mfa-link-btn" onClick={() => void handleSignOut()}>
          {t('common:auth.mfa.signOut')}
        </button>
      </div>
    </div>
  )
}
