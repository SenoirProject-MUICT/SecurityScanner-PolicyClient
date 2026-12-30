import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ArrowRight, Check, CheckCircle2, Copy } from 'lucide-react'
import { AuthSplitLayout } from '@/components/auth/auth-split-layout'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  clearProofHashFromUrl,
  getApiErrorMeta,
  installNoReferrerMeta,
  rateLimitWaitText,
  readProofTokenFromHash,
} from '@/libs/auth/account-proofs'
import { twoStepService } from '@/libs/two-step'
import type { MfaHelpReceipt } from '@/libs/two-step/types'
import '@/components/two-step/two-step.css'

type HelpStep = 'choice' | 'both' | 'form' | 'receipt'

export function TwoStepHelpPage() {
  const { t } = useTranslation(['common', 'settings'])
  const [step, setStep] = useState<HelpStep>('choice')
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [receipt, setReceipt] = useState<MfaHelpReceipt | null>(null)
  const [copied, setCopied] = useState(false)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    const trimmed = email.trim()
    if (!trimmed || !trimmed.includes('@')) {
      setEmailError(t('common:auth.login.errors.validEmail'))
      return
    }
    setEmailError('')
    setFormError('')
    setSubmitting(true)
    try {
      const result = await twoStepService.requestHelp(trimmed)
      setReceipt(result)
      setStep('receipt')
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.status === 429 || meta.code === 'rate_limited') {
        setFormError(rateLimitWaitText(meta.retryAfterSeconds, t('common:auth.mfa.errors.rateLimited')))
      } else {
        setFormError(t('common:auth.mfaHelp.errors.unavailable'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleCopyRef() {
    if (!receipt) return
    try {
      await navigator.clipboard.writeText(receipt.reference)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // User can select the text directly
    }
  }

  return (
    <AuthSplitLayout>
      {step === 'choice' && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('common:auth.mfaHelp.title')}</h2>
            <p>{t('common:auth.mfaHelp.backupIntro')}</p>
          </div>
          <Link className="mfa-link-btn" to="/login">
            {t('common:auth.mfaHelp.useBackupAfterPassword')}
          </Link>
          <div className="login-welcome" style={{ marginTop: 12 }}>
            <h3>{t('common:auth.mfaHelp.lostBothTitle')}</h3>
            <p>{t('common:auth.mfaHelp.lostBothBody')}</p>
          </div>
          <Button type="button" className="login-submit" onClick={() => setStep('form')}>
            {t('common:auth.mfaHelp.getHelpButton')}
            <ArrowRight size={15} />
          </Button>
          <div className="mfa-auth-links">
            <button type="button" className="mfa-link-btn" onClick={() => setStep('both')}>
              {t('common:auth.mfaHelp.forgotPasswordToo')}
            </button>
            <Link className="mfa-link-btn" to="/login">
              {t('common:auth.mfa.backToSignIn')}
            </Link>
          </div>
        </div>
      )}

      {step === 'both' && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('common:auth.mfaHelp.bothTitle')}</h2>
            <p>{t('common:auth.mfaHelp.bothBody1')}</p>
            <p>{t('common:auth.mfaHelp.bothBody2')}</p>
          </div>
          <Button type="button" className="login-submit" onClick={() => setStep('form')}>
            {t('common:auth.mfaHelp.getReference')}
            <ArrowRight size={15} />
          </Button>
          <div className="mfa-auth-links">
            <Link className="mfa-link-btn" to="/forgot-password">
              {t('common:auth.mfaHelp.resetPasswordFirst')}
            </Link>
            <Link className="mfa-link-btn" to="/login">
              {t('common:auth.mfa.backToSignIn')}
            </Link>
          </div>
        </div>
      )}

      {step === 'form' && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('common:auth.mfaHelp.requestTitle')}</h2>
            <p>{t('common:auth.mfaHelp.requestBody')}</p>
          </div>
          {formError && <div role="alert" className="login-alert">{formError}</div>}
          <form className="login-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <Field className="login-field" data-invalid={Boolean(emailError) || undefined}>
              <FieldLabel htmlFor="mfa-help-email">{t('common:auth.login.emailLabel')}</FieldLabel>
              <Input
                id="mfa-help-email"
                type="email"
                autoComplete="email"
                placeholder={t('common:auth.login.emailPlaceholder')}
                value={email}
                autoFocus
                onChange={(event) => { setEmailError(''); setEmail(event.target.value) }}
              />
              {emailError && <FieldError>{emailError}</FieldError>}
            </Field>
            <Button type="submit" className="login-submit" disabled={submitting}>
              {submitting ? t('common:auth.mfaHelp.gettingReference') : t('common:auth.mfaHelp.getReference')}
              <ArrowRight size={15} />
            </Button>
          </form>
          <div className="mfa-auth-links">
            <Link className="mfa-link-btn" to="/login">
              {t('common:auth.mfa.backToSignIn')}
            </Link>
          </div>
        </div>
      )}

      {step === 'receipt' && receipt && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('common:auth.mfaHelp.receiptTitle')}</h2>
          </div>
          <div className="mfa-ref-row">
            <code className="mfa-ref">{receipt.reference}</code>
            <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyRef()}>
              {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
              {copied ? t('settings:twoStep.copied') : t('common:auth.mfaHelp.copyReference')}
            </Button>
          </div>
          <p className="mfa-dialog-note">{t('common:auth.mfaHelp.receiptBody')}</p>
          <p className="mfa-dialog-note">
            {receipt.supportContact ?? t('common:auth.mfaHelp.defaultContact')}
          </p>
          <Link className="login-submit" to="/login" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
            {t('common:auth.mfa.backToSignIn')}
          </Link>
        </div>
      )}
    </AuthSplitLayout>
  )
}

export function RecoveryVetoCancelPage() {
  const { t } = useTranslation('common')
  const [token] = useState<string | null>(() => {
    const raw = readProofTokenFromHash(window.location.hash)
    if (window.location.hash) clearProofHashFromUrl()
    return raw
  })
  const [state, setState] = useState<'confirm' | 'submitting' | 'cancelled' | 'late' | 'unavailable'>(
    token ? 'confirm' : 'unavailable',
  )

  useEffect(() => installNoReferrerMeta(), [])

  async function handleConfirm() {
    if (!token || state === 'submitting') return
    setState('submitting')
    try {
      await twoStepService.cancelRecoveryByVeto(token)
      setState('cancelled')
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.code === 'reset_already_applying' || meta.status === 409) {
        setState('late')
      } else {
        setState('unavailable')
      }
    }
  }

  return (
    <AuthSplitLayout>
      {(state === 'confirm' || state === 'submitting') && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('auth.mfaVeto.title')}</h2>
            <p>{t('auth.mfaVeto.body')}</p>
          </div>
          <Button
            type="button"
            variant="destructive"
            className="login-submit"
            disabled={state === 'submitting'}
            onClick={() => void handleConfirm()}
          >
            {state === 'submitting' ? t('auth.mfaVeto.cancelling') : t('auth.mfaVeto.cancelButton')}
          </Button>
          <div className="mfa-auth-links">
            <Link className="mfa-link-btn" to="/login">{t('auth.mfa.backToSignIn')}</Link>
          </div>
        </div>
      )}

      {state === 'cancelled' && (
        <div className="mfa-form">
          <div className="login-welcome">
            <span className="mfa-status">
              <CheckCircle2 aria-hidden="true" />
              {t('auth.mfaVeto.cancelledBadge')}
            </span>
            <h2>{t('auth.mfaVeto.cancelledTitle')}</h2>
            <p>{t('auth.mfaVeto.cancelledBody')}</p>
          </div>
          <Link className="login-submit" to="/login" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
            {t('auth.mfa.backToSignIn')}
          </Link>
        </div>
      )}

      {state === 'late' && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('auth.mfaVeto.lateTitle')}</h2>
            <p>{t('auth.mfaVeto.lateBody')}</p>
          </div>
          <Link className="login-submit" to="/login" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
            {t('auth.mfa.backToSignIn')}
          </Link>
        </div>
      )}

      {state === 'unavailable' && (
        <div className="mfa-form">
          <div className="login-welcome">
            <h2>{t('auth.mfaVeto.unavailableTitle')}</h2>
            <p>{t('auth.mfaVeto.unavailableBody')}</p>
          </div>
          <Link className="login-submit" to="/login" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
            {t('auth.mfa.backToSignIn')}
          </Link>
        </div>
      )}
    </AuthSplitLayout>
  )
}
