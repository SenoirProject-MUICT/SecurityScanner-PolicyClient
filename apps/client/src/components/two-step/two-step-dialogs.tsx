import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { getApiErrorMeta, rateLimitWaitText } from '@/libs/auth/account-proofs'
import { twoStepService } from '@/libs/two-step'
import { formatBangkokDateTime, normalizeBackupCode, normalizeTotpCode } from '@/libs/two-step/format'
import type { MfaEnrollmentStart, MfaMethod, PendingRecoverySummary } from '@/libs/two-step/types'
import { QrSetupView } from './qr-setup-view'
import { BackupCodesPanel } from './backup-codes-panel'
import './two-step.css'

export type SecurityDialogKind = 'enroll' | 'replace' | 'regen' | 'disable' | 'cancel-recovery' | null

function mapMfaError(
  cause: unknown,
  t: TFunction<'settings'>,
): { message: string; field?: 'password' | 'code' } {
  const meta = getApiErrorMeta(cause)
  if (meta.status === 429 || meta.code === 'rate_limited') {
    return { message: rateLimitWaitText(meta.retryAfterSeconds, t('twoStep.errors.rateLimited')) }
  }
  if (meta.code === 'current_password_incorrect' || meta.status === 400) {
    return { message: t('twoStep.errors.wrongPassword'), field: 'password' }
  }
  if (meta.code === 'mfa_code_invalid') {
    return { message: t('twoStep.errors.invalidCode'), field: 'code' }
  }
  if (meta.code === 'revision_conflict' || meta.status === 409) {
    if (meta.code === 'mfa_required_by_workspace') return { message: t('twoStep.errors.requiredByWorkspace') }
    if (meta.code === 'mfa_required_by_platform') return { message: t('twoStep.errors.requiredByPlatform') }
    if (meta.code === 'setup_closed') return { message: t('twoStep.closed.description') }
    if (meta.code === 'reset_already_applying') return { message: t('twoStep.errors.resetApplying') }
    return { message: t('twoStep.errors.revisionConflict') }
  }
  if (meta.code === 'https_required') return { message: t('twoStep.https.description') }
  if (meta.code === 'proof_required') return { message: t('twoStep.errors.proofRequired') }
  return { message: meta.message || t('twoStep.errors.generic') }
}

export function TwoStepEnrollDialog({
  open,
  mode,
  onOpenChange,
  onCompleted,
}: {
  open: boolean
  mode: 'enroll' | 'replace'
  onOpenChange: (open: boolean) => void
  onCompleted: () => void
}) {
  const { t } = useTranslation('settings')
  const [step, setStep] = useState<'confirm' | 'scan' | 'codes'>('confirm')
  const [password, setPassword] = useState('')
  const [currentCode, setCurrentCode] = useState('')
  const [currentMethod, setCurrentMethod] = useState<MfaMethod>('totp')
  const [enrollment, setEnrollment] = useState<MfaEnrollmentStart | null>(null)
  const [newCode, setNewCode] = useState('')
  const [backupCodes, setBackupCodes] = useState<string[]>([])
  const [saved, setSaved] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [codeError, setCodeError] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  function reset() {
    setStep('confirm')
    setPassword('')
    setCurrentCode('')
    setCurrentMethod('totp')
    setEnrollment(null)
    setNewCode('')
    setBackupCodes([])
    setSaved(false)
    setPasswordError('')
    setCodeError('')
    setFormError('')
    setBusy(false)
  }

  function close(nextOpen: boolean) {
    if (busy) return
    if (!nextOpen) {
      if (step === 'codes') onCompleted()
      reset()
    }
    onOpenChange(nextOpen)
  }

  async function handleStart(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setPasswordError('')
    setCodeError('')
    setFormError('')
    if (!password) {
      setPasswordError(t('twoStep.errors.passwordRequired'))
      return
    }
    if (mode === 'replace') {
      const cleaned = currentMethod === 'totp' ? normalizeTotpCode(currentCode) : normalizeBackupCode(currentCode)
      if ((currentMethod === 'totp' && cleaned.length !== 6) || (currentMethod === 'backup_code' && cleaned.length < 4)) {
        setCodeError(currentMethod === 'totp' ? t('twoStep.errors.enterSixDigits') : t('twoStep.errors.enterBackupCode'))
        return
      }
    }
    setBusy(true)
    try {
      const confirmation = await twoStepService.createConfirmation({
        action: mode,
        currentPassword: password,
        ...(mode === 'replace'
          ? {
              code: currentMethod === 'totp' ? normalizeTotpCode(currentCode) : normalizeBackupCode(currentCode),
              method: currentMethod,
            }
          : {}),
      })
      const started = await twoStepService.startEnrollment(confirmation.confirmationToken)
      setPassword('')
      setCurrentCode('')
      setEnrollment(started)
      setStep('scan')
    } catch (cause) {
      const mapped = mapMfaError(cause, t)
      if (mapped.field === 'password') setPasswordError(mapped.message)
      else if (mapped.field === 'code') setCodeError(mapped.message)
      else setFormError(mapped.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleVerify(event: FormEvent) {
    event.preventDefault()
    if (!enrollment || busy) return
    const cleaned = normalizeTotpCode(newCode)
    if (cleaned.length !== 6) {
      setCodeError(t('twoStep.errors.enterSixDigits'))
      return
    }
    setCodeError('')
    setFormError('')
    setBusy(true)
    try {
      const confirmed = await twoStepService.confirmEnrollment(enrollment.enrollmentId, cleaned)
      setBackupCodes(confirmed.backupCodes)
      setStep('codes')
    } catch (cause) {
      const mapped = mapMfaError(cause, t)
      if (mapped.field === 'code') setCodeError(mapped.message)
      else setFormError(mapped.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="mfa-dialog-content">
        <DialogHeader>
          <DialogTitle>
            {step === 'codes'
              ? t('twoStep.backup.title')
              : step === 'scan'
                ? mode === 'replace' ? t('twoStep.replace.scanTitle') : t('twoStep.setup.scanTitle')
                : mode === 'replace' ? t('twoStep.replace.title') : t('twoStep.setup.confirmTitle')}
          </DialogTitle>
          {step === 'confirm' && (
            <DialogDescription>
              {mode === 'replace' ? t('twoStep.replace.description') : t('twoStep.setup.confirmDescription')}
            </DialogDescription>
          )}
        </DialogHeader>

        {step === 'confirm' && (
          <form className="mfa-form" onSubmit={(event) => void handleStart(event)} noValidate>
            {formError && <p className="mfa-status is-danger" role="alert">{formError}</p>}
            <Field data-invalid={Boolean(passwordError) || undefined}>
              <FieldLabel htmlFor="mfa-enroll-password">{t('twoStep.currentPassword')}</FieldLabel>
              <Input
                id="mfa-enroll-password"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                aria-invalid={Boolean(passwordError)}
                onChange={(event) => { setPasswordError(''); setPassword(event.target.value) }}
              />
              {passwordError && <FieldError>{passwordError}</FieldError>}
            </Field>

            {mode === 'replace' && (
              <Field data-invalid={Boolean(codeError) || undefined}>
                <FieldLabel htmlFor="mfa-replace-current-code">
                  {currentMethod === 'totp' ? t('twoStep.codeLabel') : t('twoStep.backup.inputLabel')}
                </FieldLabel>
                <Input
                  id="mfa-replace-current-code"
                  className={currentMethod === 'totp' ? 'mfa-code-input' : 'mfa-mono'}
                  inputMode={currentMethod === 'totp' ? 'numeric' : 'text'}
                  autoComplete="one-time-code"
                  maxLength={currentMethod === 'totp' ? 6 : 32}
                  value={currentCode}
                  disabled={busy}
                  aria-invalid={Boolean(codeError)}
                  onChange={(event) => {
                    setCodeError('')
                    setCurrentCode(currentMethod === 'totp' ? normalizeTotpCode(event.target.value) : event.target.value.toUpperCase())
                  }}
                />
                {codeError && <FieldError>{codeError}</FieldError>}
                <button
                  type="button"
                  className="mfa-link-btn"
                  style={{ marginTop: 4 }}
                  onClick={() => {
                    setCurrentMethod((m) => (m === 'totp' ? 'backup_code' : 'totp'))
                    setCurrentCode('')
                    setCodeError('')
                  }}
                >
                  {currentMethod === 'totp' ? t('twoStep.replace.useBackupInstead') : t('twoStep.replace.useAppInstead')}
                </button>
              </Field>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>
                {t('twoStep.cancel')}
              </Button>
              <Button type="submit" className="primary-action" disabled={busy}>
                {busy ? t('twoStep.checking') : t('twoStep.continue')}
              </Button>
            </DialogFooter>
          </form>
        )}

        {step === 'scan' && enrollment && (
          <form className="mfa-form" onSubmit={(event) => void handleVerify(event)} noValidate>
            {formError && <p className="mfa-status is-danger" role="alert">{formError}</p>}
            <QrSetupView
              otpauthUri={enrollment.otpauthUri}
              secret={enrollment.secret}
              code={newCode}
              onCodeChange={(value) => { setCodeError(''); setNewCode(value) }}
              codeError={codeError}
              description={mode === 'replace' ? t('twoStep.replace.scanDescription') : undefined}
              inputId="mfa-enroll-verify-code"
              disabled={busy}
            />
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>
                {t('twoStep.cancel')}
              </Button>
              <Button type="submit" variant={mode === 'replace' ? 'destructive' : 'default'} disabled={busy}>
                {busy ? t('twoStep.verifying') : mode === 'replace' ? t('twoStep.replace.confirmButton') : t('twoStep.setup.verifyButton')}
              </Button>
            </DialogFooter>
          </form>
        )}

        {step === 'codes' && (
          <BackupCodesPanel
            codes={backupCodes}
            headingStatus={t('twoStep.statusOnBanner')}
            acknowledged={saved}
            onAcknowledgedChange={setSaved}
            onDone={() => {
              onCompleted()
              reset()
              onOpenChange(false)
            }}
            checkboxId="mfa-dialog-codes-saved"
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

export function TwoStepRegenerateDialog({
  open,
  onOpenChange,
  onCompleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCompleted: () => void
}) {
  const { t } = useTranslation('settings')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null)
  const [saved, setSaved] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [codeError, setCodeError] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  function reset() {
    setPassword('')
    setCode('')
    setBackupCodes(null)
    setSaved(false)
    setPasswordError('')
    setCodeError('')
    setFormError('')
    setBusy(false)
  }

  function close(nextOpen: boolean) {
    if (busy) return
    if (!nextOpen) {
      if (backupCodes) onCompleted()
      reset()
    }
    onOpenChange(nextOpen)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setPasswordError('')
    setCodeError('')
    setFormError('')
    if (!password) {
      setPasswordError(t('twoStep.errors.passwordRequired'))
      return
    }
    const cleaned = normalizeTotpCode(code)
    if (cleaned.length !== 6) {
      setCodeError(t('twoStep.errors.enterSixDigits'))
      return
    }
    setBusy(true)
    try {
      const confirmation = await twoStepService.createConfirmation({
        action: 'backup_codes',
        currentPassword: password,
        code: cleaned,
        method: 'totp',
      })
      const result = await twoStepService.regenerateBackupCodes({ confirmationToken: confirmation.confirmationToken })
      setPassword('')
      setCode('')
      setBackupCodes(result.backupCodes)
    } catch (cause) {
      const mapped = mapMfaError(cause, t)
      if (mapped.field === 'password') setPasswordError(mapped.message)
      else if (mapped.field === 'code') setCodeError(mapped.message)
      else setFormError(mapped.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="mfa-dialog-content">
        <DialogHeader>
          <DialogTitle>{backupCodes ? t('twoStep.backup.title') : t('twoStep.regen.title')}</DialogTitle>
          {!backupCodes && <DialogDescription>{t('twoStep.regen.description')}</DialogDescription>}
        </DialogHeader>
        {backupCodes ? (
          <BackupCodesPanel
            codes={backupCodes}
            acknowledged={saved}
            onAcknowledgedChange={setSaved}
            onDone={() => {
              onCompleted()
              reset()
              onOpenChange(false)
            }}
            checkboxId="mfa-regen-codes-saved"
          />
        ) : (
          <form className="mfa-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            {formError && <p className="mfa-status is-danger" role="alert">{formError}</p>}
            <Field data-invalid={Boolean(passwordError) || undefined}>
              <FieldLabel htmlFor="mfa-regen-password">{t('twoStep.currentPassword')}</FieldLabel>
              <Input
                id="mfa-regen-password"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                aria-invalid={Boolean(passwordError)}
                onChange={(event) => { setPasswordError(''); setPassword(event.target.value) }}
              />
              {passwordError && <FieldError>{passwordError}</FieldError>}
            </Field>
            <Field data-invalid={Boolean(codeError) || undefined}>
              <FieldLabel htmlFor="mfa-regen-code">{t('twoStep.codeLabel')}</FieldLabel>
              <Input
                id="mfa-regen-code"
                className="mfa-code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={code}
                disabled={busy}
                aria-invalid={Boolean(codeError)}
                onChange={(event) => { setCodeError(''); setCode(normalizeTotpCode(event.target.value)) }}
              />
              {codeError && <FieldError>{codeError}</FieldError>}
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>
                {t('twoStep.cancel')}
              </Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy ? t('twoStep.checking') : t('twoStep.regen.confirmButton')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function TwoStepDisableDialog({
  open,
  onOpenChange,
  onDisabled,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDisabled: () => void
}) {
  const { t } = useTranslation('settings')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [codeError, setCodeError] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  function close(nextOpen: boolean) {
    if (busy) return
    if (!nextOpen) {
      setPassword('')
      setCode('')
      setPasswordError('')
      setCodeError('')
      setFormError('')
    }
    onOpenChange(nextOpen)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setPasswordError('')
    setCodeError('')
    setFormError('')
    if (!password) {
      setPasswordError(t('twoStep.errors.passwordRequired'))
      return
    }
    const cleaned = normalizeTotpCode(code)
    if (cleaned.length !== 6) {
      setCodeError(t('twoStep.errors.enterSixDigits'))
      return
    }
    setBusy(true)
    try {
      const confirmation = await twoStepService.createConfirmation({
        action: 'disable',
        currentPassword: password,
        code: cleaned,
        method: 'totp',
      })
      await twoStepService.disable({ confirmationToken: confirmation.confirmationToken })
      setPassword('')
      setCode('')
      onOpenChange(false)
      onDisabled()
    } catch (cause) {
      const mapped = mapMfaError(cause, t)
      if (mapped.field === 'password') setPasswordError(mapped.message)
      else if (mapped.field === 'code') setCodeError(mapped.message)
      else setFormError(mapped.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="mfa-dialog-content">
        <DialogHeader>
          <DialogTitle>{t('twoStep.disable.title')}</DialogTitle>
          <DialogDescription>{t('twoStep.disable.description')}</DialogDescription>
        </DialogHeader>
        <form className="mfa-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
          {formError && <p className="mfa-status is-danger" role="alert">{formError}</p>}
          <Field data-invalid={Boolean(passwordError) || undefined}>
            <FieldLabel htmlFor="mfa-disable-password">{t('twoStep.currentPassword')}</FieldLabel>
            <Input
              id="mfa-disable-password"
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={busy}
              aria-invalid={Boolean(passwordError)}
              onChange={(event) => { setPasswordError(''); setPassword(event.target.value) }}
            />
            {passwordError && <FieldError>{passwordError}</FieldError>}
          </Field>
          <Field data-invalid={Boolean(codeError) || undefined}>
            <FieldLabel htmlFor="mfa-disable-code">{t('twoStep.codeLabel')}</FieldLabel>
            <Input
              id="mfa-disable-code"
              className="mfa-code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              disabled={busy}
              aria-invalid={Boolean(codeError)}
              onChange={(event) => { setCodeError(''); setCode(normalizeTotpCode(event.target.value)) }}
            />
            {codeError && <FieldError>{codeError}</FieldError>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>
              {t('twoStep.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('twoStep.checking') : t('twoStep.disable.confirmButton')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function CancelRecoveryDialog({
  open,
  recovery,
  onOpenChange,
  onCancelled,
}: {
  open: boolean
  recovery: PendingRecoverySummary | null
  onOpenChange: (open: boolean) => void
  onCancelled: () => void
}) {
  const { t, i18n } = useTranslation('settings')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function handleConfirm() {
    if (!recovery || busy) return
    setError('')
    setBusy(true)
    try {
      await twoStepService.cancelOwnRecovery({ caseId: recovery.id, revision: recovery.revision })
      onOpenChange(false)
      onCancelled()
    } catch (cause) {
      const mapped = mapMfaError(cause, t)
      setError(mapped.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { setError(''); onOpenChange(next) } }}>
      <DialogContent className="mfa-dialog-content">
        <DialogHeader>
          <DialogTitle>{t('twoStep.recovery.cancelTitle')}</DialogTitle>
          <DialogDescription>
            {recovery
              ? t('twoStep.recovery.cancelDescription', {
                  when: formatBangkokDateTime(recovery.completesAt, i18n.language),
                })
              : ''}
          </DialogDescription>
        </DialogHeader>
        {error && <p className="mfa-status is-danger" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {t('twoStep.recovery.keepWaiting')}
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void handleConfirm()}>
            {busy ? t('twoStep.recovery.cancelling') : t('twoStep.recovery.cancelButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
