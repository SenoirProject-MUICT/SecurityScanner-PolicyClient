import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { LockKeyhole } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SettingsSection } from '@/components/settings/settings-section'
import { FeatureStatusRow } from '@/components/settings/feature-status-row'
import { InviteLinkField } from '@/components/workspace/invite-link-field'
import {
  createIdempotencyKey,
  getApiErrorMeta,
  rateLimitWaitText,
} from '@/libs/auth/account-proofs'
import { emailStatusTips, getProviderSpec } from '@/libs/platform/email'
import { isForbiddenError, platformQueryKeys, usePlatformEmail } from '@/libs/platform/hooks'
import { platformService } from '@/libs/platform'
import { useAuth } from '@/stores/auth-store'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'
import '@/components/settings/settings-button.css'
import '@/components/workspace/invite-dialog.css'
import '@/pages/forgot-password/recovery.css'

type IssuedLink = {
  targetEmail: string
  resetUrl: string | null
}

export default function AdminPasswordResetsSection() {
  const { t } = useTranslation('settings')
  const section = sectionById('admin-password-resets')
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const emailQuery = usePlatformEmail()

  const [targetEmail, setTargetEmail] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [issued, setIssued] = useState<IssuedLink | null>(null)

  const idempotencyKeyRef = useRef<string | null>(null)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const submitButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => () => {
    setCurrentPassword('')
    setIssued(null)
  }, [])

  if (emailQuery.isError && isForbiddenError(emailQuery.error)) {
    return <AdminLostAccess />
  }

  const emailSettings = emailQuery.data
  const emailFailing = Boolean(emailSettings?.failing)
  const emailAvailable = emailSettings?.emailLinkState === 'available' && !emailFailing
  const emailReason = emailSettings?.emailLinkState === 'https_required'
    ? 'https_required'
    : emailFailing
      ? 'failing'
      : 'off'
  const serviceName = emailSettings?.failing
    ? getProviderSpec(emailSettings.failing.provider).name
    : undefined
  const tips = emailStatusTips(emailReason, 'owner', serviceName)

  function clearKeyIfTargetChanged(nextEmail: string) {
    if (nextEmail !== targetEmail) {
      idempotencyKeyRef.current = null
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return

    const trimmedEmail = targetEmail.trim().toLowerCase()
    setEmailError(null)
    setPasswordError(null)
    setFormError(null)

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setEmailError(t('admin.passwordResets.invalidEmail'))
      emailInputRef.current?.focus()
      return
    }
    if (user?.email && trimmedEmail === user.email.trim().toLowerCase()) {
      setEmailError(t('admin.passwordResets.ownAccount'))
      emailInputRef.current?.focus()
      return
    }
    if (!currentPassword) {
      setPasswordError(t('admin.passwordResets.passwordRequired'))
      passwordInputRef.current?.focus()
      return
    }

    const key = idempotencyKeyRef.current ?? createIdempotencyKey()
    idempotencyKeyRef.current = key
    const secret = currentPassword
    setSubmitting(true)

    try {
      const result = await platformService.createPasswordResetLink(
        { email: trimmedEmail, currentPassword: secret },
        key,
      )
      // Fresh key for the next link.
      idempotencyKeyRef.current = null
      setIssued({ targetEmail: trimmedEmail, resetUrl: result.resetUrl })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('accounts') })
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (isForbiddenError(cause) && meta.code !== 'reset_target_forbidden') {
        return
      }
      if (meta.code === 'current_password_incorrect' || meta.status === 400) {
        idempotencyKeyRef.current = null
        setPasswordError(t('admin.passwordResets.wrongPassword'))
        passwordInputRef.current?.focus()
        return
      }
      if (meta.code === 'reset_target_forbidden') {
        idempotencyKeyRef.current = null
        setEmailError(t('admin.passwordResets.ownAccount'))
        emailInputRef.current?.focus()
        return
      }
      if (meta.code === 'account_not_found' || meta.status === 404) {
        idempotencyKeyRef.current = null
        setEmailError(t('admin.passwordResets.noAccount'))
        emailInputRef.current?.focus()
        return
      }
      if (meta.code === 'use_email_recovery') {
        idempotencyKeyRef.current = null
        setEmailError(t('admin.passwordResets.useEmailRecovery'))
        emailInputRef.current?.focus()
        return
      }
      if (meta.code === 'idempotency_conflict') {
        idempotencyKeyRef.current = null
        setFormError(meta.message || t('admin.passwordResets.startAgain'))
        return
      }
      if (meta.code === 'recovery_in_progress' || meta.code === 'app_address_invalid') {
        setFormError(meta.message || t('admin.passwordResets.cannotRightNow'))
        return
      }
      if (meta.code === 'rate_limited' || meta.status === 429) {
        setFormError(rateLimitWaitText(meta.retryAfterSeconds))
        return
      }
      // Keep the same Idempotency-Key so retrying a transient 5xx/network failure won't make a duplicate link.
      setFormError(meta.message || t('admin.passwordResets.failed'))
    } finally {
      setCurrentPassword('')
      setSubmitting(false)
    }
  }

  function closeIssuedDialog() {
    setIssued(null)
    setTargetEmail('')
  }

  return <>
    <SectionHeader section={section} />

    <SettingsSection
      id="adm-password-resets-form"
      headingLevel="h3"
      title={t('admin.passwordResets.formTitle')}
      description={emailAvailable ? t('admin.passwordResets.formDescAvailable') : t('admin.passwordResets.formDescKnow')}
    >
      <div className="pwreset-status-pad">
        <ul className="fsr-list">
          <FeatureStatusRow
            icon={<LockKeyhole strokeWidth={1.75} />}
            name={t('admin.passwordResets.featureName')}
            status={emailAvailable ? 'on' : emailFailing ? 'cant-send' : 'cant-use'}
            tip={emailAvailable ? undefined : tips.resets}
          />
        </ul>
      </div>

      <div className="pwreset-form-wrap">
        <form className="pwreset-form" onSubmit={handleSubmit} noValidate>
          <div className="pwreset-field">
            <label htmlFor="pwreset-email">{t('admin.passwordResets.emailLabel')}</label>
            <Input
              ref={emailInputRef}
              id="pwreset-email"
              type="email"
              autoComplete="off"
              spellCheck={false}
              value={targetEmail}
              disabled={submitting}
              aria-invalid={emailError ? true : undefined}
              aria-describedby={emailError ? 'pwreset-email-error' : undefined}
              onChange={(event) => {
                const next = event.target.value
                clearKeyIfTargetChanged(next)
                setTargetEmail(next)
                if (emailError) setEmailError(null)
                if (formError) setFormError(null)
              }}
            />
            {emailError && <p id="pwreset-email-error" className="pwreset-field-error" role="alert">{emailError}</p>}
          </div>

          <div className="pwreset-field">
            <label htmlFor="pwreset-owner-password">{t('admin.passwordResets.passwordLabel')}</label>
            <Input
              ref={passwordInputRef}
              id="pwreset-owner-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              disabled={submitting}
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={passwordError ? 'pwreset-password-error' : undefined}
              onChange={(event) => {
                setCurrentPassword(event.target.value)
                if (passwordError) setPasswordError(null)
                if (formError) setFormError(null)
              }}
            />
            {passwordError && <p id="pwreset-password-error" className="pwreset-field-error" role="alert">{passwordError}</p>}
          </div>

          {formError && <p className="pwreset-field-error" role="alert">{formError}</p>}

          <div>
            <Button
              ref={submitButtonRef}
              type="submit"
              size="sm"
              className="settings-button settings-button-sm settings-button-primary"
              disabled={submitting}
            >
              {submitting ? t('admin.passwordResets.making') : t('admin.passwordResets.make')}
            </Button>
          </div>
        </form>
      </div>
    </SettingsSection>

    <RecentChanges area="accounts" />

    <Dialog open={issued !== null} onOpenChange={(next) => { if (!next) closeIssuedDialog() }}>
      <DialogContent
        layer="nested"
        className="pwreset-link-dialog max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg"
        finalFocus={submitButtonRef}
      >
        <span className="pwreset-sheet-handle" aria-hidden="true" data-sheet-grab="" />
        <DialogHeader>
          <DialogTitle>{t('admin.passwordResets.dialogTitle', { email: issued?.targetEmail ?? '' })}</DialogTitle>
          <DialogDescription>
            {t('admin.passwordResets.dialogDesc')}
          </DialogDescription>
        </DialogHeader>

        {issued?.resetUrl ? (
          <>
            <InviteLinkField key={issued.resetUrl} url={issued.resetUrl} />
            <p className="pwreset-dialog-note">
              {t('admin.passwordResets.worksOnce')}
            </p>
          </>
        ) : (
          <p className="pwreset-dialog-note">
            {t('admin.passwordResets.alreadyMade')}
          </p>
        )}

        <DialogFooter className="mt-5">
          <Button
            type="button"
            className="settings-button settings-button-primary"
            onClick={closeIssuedDialog}
          >
            {t('admin.passwordResets.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
