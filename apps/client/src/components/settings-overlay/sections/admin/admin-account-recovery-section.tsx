import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, CheckCircle2, Clock, Copy, MinusCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { getApiErrorMeta, rateLimitWaitText } from '@/libs/auth/account-proofs'
import { isForbiddenError } from '@/libs/platform/hooks'
import { twoStepService } from '@/libs/two-step'
import {
  useCancelRecoveryRequestAsOwner,
  useCreateRecoveryRequest,
  useMfaStatus,
  useRecoveryRequests,
} from '@/libs/two-step/hooks'
import {
  formatBangkokDateTime,
  normalizeTotpCode,
  RECOVERY_STATE_VALUES,
  VERIFICATION_METHOD_VALUES,
} from '@/libs/two-step/format'
import type {
  RecoveryLookupResult,
  RecoveryRequestItem,
  RecoveryRequestState,
  RecoveryVerificationMethod,
} from '@/libs/two-step/types'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import '@/components/two-step/two-step.css'

type LookupProblem = 'none' | 'ambiguous' | 'self' | 'stale' | null

export default function AdminAccountRecoverySection() {
  const { t, i18n } = useTranslation('settings')
  const section = sectionById('admin-account-recovery')
  const ownerMfa = useMfaStatus()
  const [stateFilter, setStateFilter] = useState<RecoveryRequestState | null>(null)
  const listQuery = useRecoveryRequests(stateFilter)
  const createMutation = useCreateRecoveryRequest()
  const cancelMutation = useCancelRecoveryRequestAsOwner()

  const [email, setEmail] = useState('')
  const [helpReference, setHelpReference] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [totpCode, setTotpCode] = useState('')
  const [lookupError, setLookupError] = useState('')
  const [lookupProblem, setLookupProblem] = useState<LookupProblem>(null)
  const [lookingUp, setLookingUp] = useState(false)
  const [lookupResult, setLookupResult] = useState<RecoveryLookupResult | null>(null)
  const [lostAccess, setLostAccess] = useState(false)

  // Schedule dialog state
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [verificationMethod, setVerificationMethod] = useState<RecoveryVerificationMethod | ''>('')
  const [reason, setReason] = useState('')
  const [identityChecked, setIdentityChecked] = useState(false)
  const [contactNotified, setContactNotified] = useState(false)
  const [scheduleError, setScheduleError] = useState('')

  // Cancel dialog state
  const [cancelTarget, setCancelTarget] = useState<RecoveryRequestItem | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelError, setCancelError] = useState('')

  const [copiedCommand, setCopiedCommand] = useState<string | null>(null)

  const header = <SectionHeader section={section} />

  if (lostAccess || (listQuery.isError && isForbiddenError(listQuery.error))) {
    return (
      <>
        {header}
        <AdminLostAccess />
      </>
    )
  }

  const ownerNeedsTotp = Boolean(ownerMfa.data?.enrolled)

  function clearScheduleForm() {
    setScheduleOpen(false)
    setVerificationMethod('')
    setReason('')
    setIdentityChecked(false)
    setContactNotified(false)
    setScheduleError('')
  }

  async function handleLookup(event: FormEvent) {
    event.preventDefault()
    if (lookingUp) return
    setLookupError('')
    setLookupProblem(null)
    const trimmedEmail = email.trim().toLowerCase()
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLookupError(t('admin.accountRecovery.errors.invalidEmail'))
      return
    }
    if (!currentPassword) {
      setLookupError(t('admin.accountRecovery.errors.passwordRequired'))
      return
    }
    const cleanedTotp = normalizeTotpCode(totpCode)
    if (ownerNeedsTotp && cleanedTotp.length !== 6) {
      setLookupError(t('twoStep.errors.enterSixDigits'))
      return
    }
    setLookingUp(true)
    try {
      const result = await twoStepService.lookupRecoveryTarget({
        email: trimmedEmail,
        currentPassword,
        ...(ownerNeedsTotp ? { totpCode: cleanedTotp } : {}),
      })
      setCurrentPassword('')
      setTotpCode('')
      clearScheduleForm()
      setLookupResult(result)
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.status === 403 && meta.code !== 'self_recovery_requires_server' && meta.code !== 'proof_required') {
        setLostAccess(true)
        return
      }
      if (meta.status === 429 || meta.code === 'rate_limited') {
        setLookupError(rateLimitWaitText(meta.retryAfterSeconds, t('twoStep.errors.rateLimited')))
        return
      }
      if (meta.code === 'self_recovery_requires_server') {
        setLookupProblem('self')
        return
      }
      if (meta.code === 'account_unavailable' || meta.status === 404) {
        setLookupProblem('none')
        return
      }
      if (meta.code === 'ambiguous_account' || meta.status === 409) {
        setLookupProblem('ambiguous')
        return
      }
      if (meta.code === 'current_password_incorrect' || meta.status === 400) {
        setLookupError(t('twoStep.errors.wrongPassword'))
        return
      }
      if (meta.code === 'mfa_code_invalid') {
        setLookupError(t('twoStep.errors.invalidCode'))
        return
      }
      setLookupError(meta.message || t('admin.accountRecovery.errors.lookupFailed'))
    } finally {
      setLookingUp(false)
    }
  }

  async function handleSchedule(event: FormEvent) {
    event.preventDefault()
    if (!lookupResult || createMutation.isPending) return
    setScheduleError('')
    if (!verificationMethod) {
      setScheduleError(t('admin.accountRecovery.errors.methodRequired'))
      return
    }
    const trimmedReason = reason.trim()
    if (trimmedReason.length < 3) {
      setScheduleError(t('admin.accountRecovery.errors.reasonRequired'))
      return
    }
    if (!identityChecked || !contactNotified) {
      setScheduleError(t('admin.accountRecovery.errors.attestRequired'))
      return
    }
    try {
      const created = await createMutation.mutateAsync({
        targetUserId: lookupResult.target.id,
        confirmationToken: lookupResult.confirmationToken,
        verificationMethod,
        reason: trimmedReason,
        identityChecked: true,
        contactNotified: true,
      })
      clearScheduleForm()
      setLookupResult(null)
      setEmail('')
      setHelpReference('')
      toast.success(t('admin.accountRecovery.toast.scheduled', { ref: created.referenceCode }))
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.code === 'proof_required' || meta.status === 403) {
        clearScheduleForm()
        setLookupResult(null)
        setLookupProblem('stale')
        return
      }
      if (meta.code === 'recovery_in_progress' || meta.status === 409) {
        setScheduleError(t('admin.accountRecovery.errors.alreadyScheduled'))
        return
      }
      setScheduleError(meta.message || t('admin.accountRecovery.errors.scheduleFailed'))
    }
  }

  async function handleOwnerCancel(event: FormEvent) {
    event.preventDefault()
    if (!cancelTarget || cancelMutation.isPending) return
    setCancelError('')
    try {
      await cancelMutation.mutateAsync({
        requestId: cancelTarget.id,
        reason: cancelReason.trim() || undefined,
        revision: cancelTarget.revision,
      })
      setCancelTarget(null)
      setCancelReason('')
      toast.success(t('admin.accountRecovery.toast.cancelled'))
    } catch (cause) {
      const meta = getApiErrorMeta(cause)
      if (meta.code === 'reset_already_applying') {
        setCancelError(t('twoStep.errors.resetApplying'))
      } else if (meta.code === 'revision_conflict') {
        setCancelError(t('twoStep.errors.revisionConflict'))
      } else {
        setCancelError(meta.message || t('admin.accountRecovery.errors.cancelFailed'))
      }
    }
  }

  async function copyCommand(command: string) {
    try {
      await navigator.clipboard.writeText(command)
      setCopiedCommand(command)
      window.setTimeout(() => setCopiedCommand(null), 2000)
    } catch {
      // Allow manual selection
    }
  }

  const items = listQuery.data?.items ?? []

  return (
    <>
      {header}

      <p className="mfa-dialog-note" style={{ marginBottom: 20 }}>
        {t('admin.accountRecovery.guidance')}
      </p>

      {lookupProblem ? (
        <StateView
          kind={lookupProblem === 'self' ? 'no-access' : 'empty'}
          size="section"
          headingLevel={3}
          title={t(`admin.accountRecovery.problem.${lookupProblem}.title`)}
          description={t(`admin.accountRecovery.problem.${lookupProblem}.description`)}
          action={{
            label: t('admin.accountRecovery.backToLookup'),
            onClick: () => setLookupProblem(null),
          }}
        />
      ) : lookupResult ? (
        <div className="mfa-rows" style={{ marginBottom: 28 }}>
          <div className="mfa-row">
            <div className="mfa-row-main">
              <strong>{lookupResult.target.name} · {lookupResult.target.email}</strong>
              <p>
                {lookupResult.activeCase
                  ? t('admin.accountRecovery.match.hasActive', { ref: lookupResult.activeCase.referenceCode })
                  : t('admin.accountRecovery.match.eligible')}
              </p>
              <p>{t('admin.accountRecovery.match.privacyNote')}</p>
            </div>
            <div className="mfa-row-actions">
              <span className={`mfa-status${lookupResult.activeCase ? ' is-wait' : ''}`}>
                {lookupResult.activeCase ? <Clock aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
                {lookupResult.activeCase
                  ? t('admin.accountRecovery.match.statusScheduled')
                  : t('admin.accountRecovery.match.statusEligible')}
              </span>
            </div>
          </div>
          <div className="mfa-row">
            <div className="mfa-row-actions">
              <Button type="button" variant="outline" onClick={() => { clearScheduleForm(); setLookupResult(null) }}>
                {t('admin.accountRecovery.backToLookup')}
              </Button>
              {!lookupResult.activeCase && (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    setScheduleError('')
                    setScheduleOpen(true)
                  }}
                >
                  {t('admin.accountRecovery.reviewReset')}
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <form className="mfa-form" onSubmit={(event) => void handleLookup(event)} noValidate style={{ marginBottom: 32 }}>
          {lookupError && <p className="mfa-status is-danger" role="alert">{lookupError}</p>}
          <Field>
            <FieldLabel htmlFor="recovery-lookup-email">{t('admin.accountRecovery.lookupEmail')}</FieldLabel>
            <Input
              id="recovery-lookup-email"
              type="email"
              autoComplete="off"
              placeholder="person@company.example"
              value={email}
              disabled={lookingUp}
              onChange={(event) => { setLookupError(''); setEmail(event.target.value) }}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="recovery-lookup-ref">{t('admin.accountRecovery.helpReferenceOptional')}</FieldLabel>
            <Input
              id="recovery-lookup-ref"
              autoComplete="off"
              placeholder="ZR-4827-K"
              value={helpReference}
              disabled={lookingUp}
              onChange={(event) => setHelpReference(event.target.value.toUpperCase())}
            />
          </Field>
          <h3 style={{ margin: '8px 0 0', fontSize: 15, fontWeight: 600 }}>
            {t('admin.accountRecovery.confirmIdentityHeading')}
          </h3>
          <Field>
            <FieldLabel htmlFor="recovery-owner-password">{t('twoStep.currentPassword')}</FieldLabel>
            <Input
              id="recovery-owner-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              disabled={lookingUp}
              onChange={(event) => { setLookupError(''); setCurrentPassword(event.target.value) }}
            />
          </Field>
          {ownerNeedsTotp && (
            <Field>
              <FieldLabel htmlFor="recovery-owner-totp">{t('twoStep.codeLabel')}</FieldLabel>
              <Input
                id="recovery-owner-totp"
                className="mfa-code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={totpCode}
                disabled={lookingUp}
                onChange={(event) => { setLookupError(''); setTotpCode(normalizeTotpCode(event.target.value)) }}
              />
            </Field>
          )}
          <div>
            <Button type="submit" className="primary-action" disabled={lookingUp}>
              {lookingUp ? t('twoStep.checking') : t('admin.accountRecovery.findAccount')}
            </Button>
          </div>
        </form>
      )}

      <section aria-labelledby="recovery-requests-heading" style={{ borderTop: '1px solid var(--border-default)', paddingTop: 24 }}>
        <h3 id="recovery-requests-heading" style={{ margin: 0, fontSize: 16, fontWeight: 650 }}>
          {t('admin.accountRecovery.requestsHeading')}
        </h3>
        <div className="mfa-recovery-filter" role="group" aria-label={t('admin.accountRecovery.filterAria')}>
          <Button
            type="button"
            variant={stateFilter === null ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setStateFilter(null)}
          >
            {t('admin.accountRecovery.filterAll')}
          </Button>
          {RECOVERY_STATE_VALUES.map((st) => (
            <Button
              key={st}
              type="button"
              variant={stateFilter === st ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setStateFilter(st)}
            >
              {t(`admin.accountRecovery.state.${st}`)}
            </Button>
          ))}
        </div>

        {listQuery.isPending ? (
          <div className="mfa-skeleton" aria-busy="true">
            <Skeleton style={{ height: 20, width: '70%' }} />
            <Skeleton style={{ height: 14, width: '50%' }} />
          </div>
        ) : listQuery.isError ? (
          <StateView
            kind="error"
            size="section"
            headingLevel={4}
            title={t('admin.accountRecovery.loadErrorTitle')}
            description={t('admin.accountRecovery.loadErrorBody')}
            action={{ label: t('twoStep.tryAgain'), onClick: () => void listQuery.refetch() }}
          />
        ) : items.length === 0 ? (
          <StateView
            kind="empty"
            size="section"
            headingLevel={4}
            title={t('admin.accountRecovery.emptyTitle')}
            description={t('admin.accountRecovery.emptyBody')}
          />
        ) : (
          <div>
            {items.map((item) => {
              const isPending = item.state === 'scheduled' || item.state === 'applying'
              return (
                <div key={item.id} className="mfa-recovery-item" data-recovery-id={item.id}>
                  <div className="mfa-recovery-item-main">
                    <code className="mfa-ref">{item.referenceCode}</code>
                    <p>
                      {t('admin.accountRecovery.completesAt', {
                        when: formatBangkokDateTime(item.completesAt, i18n.language),
                      })}
                    </p>
                    {item.reason && <p>{item.reason}</p>}
                  </div>
                  <div className="mfa-row-actions">
                    <span className={`mfa-status${item.state === 'completed' ? '' : isPending ? ' is-wait' : ' is-muted'}`}>
                      {item.state === 'completed'
                        ? <CheckCircle2 aria-hidden="true" />
                        : isPending
                          ? <Clock aria-hidden="true" />
                          : <MinusCircle aria-hidden="true" />}
                      {t(`admin.accountRecovery.state.${item.state}`)}
                    </span>
                    {item.state === 'scheduled' && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => {
                          setCancelError('')
                          setCancelReason('')
                          setCancelTarget(item)
                        }}
                      >
                        {t('twoStep.recovery.cancelButton')}
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <details style={{ marginTop: 28, borderTop: '1px solid var(--border-default)', paddingTop: 18 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>
          {t('admin.accountRecovery.ownerLockedOutTitle')}
        </summary>
        <p className="mfa-dialog-note" style={{ marginTop: 8 }}>
          {t('admin.accountRecovery.ownerLockedOutBody')}
        </p>
        <div className="mfa-command-list">
          {['sudo zentra recover-owner-mfa', 'pnpm recover-platform-owner-mfa'].map((cmd) => (
            <div key={cmd} className="mfa-command-item">
              <code>{cmd}</code>
              <Button type="button" variant="outline" size="sm" onClick={() => void copyCommand(cmd)}>
                {copiedCommand === cmd ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
                {copiedCommand === cmd ? t('twoStep.copied') : t('admin.accountRecovery.copyCommand')}
              </Button>
            </div>
          ))}
        </div>
      </details>

      <RecentChanges area="accounts" />

      <Dialog open={scheduleOpen} onOpenChange={(next) => { if (!createMutation.isPending) setScheduleOpen(next) }}>
        <DialogContent className="mfa-dialog-content">
          <DialogHeader>
            <DialogTitle>{t('admin.accountRecovery.scheduleTitle')}</DialogTitle>
            <DialogDescription>
              {lookupResult
                ? t('admin.accountRecovery.scheduleDescription', {
                    name: lookupResult.target.name,
                    email: lookupResult.target.email,
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <form className="mfa-form" onSubmit={(event) => void handleSchedule(event)} noValidate>
            {scheduleError && <p className="mfa-status is-danger" role="alert">{scheduleError}</p>}
            <Field>
              <FieldLabel htmlFor="recovery-method">{t('admin.accountRecovery.methodLabel')}</FieldLabel>
              <select
                id="recovery-method"
                className="mfa-recovery-select"
                value={verificationMethod}
                onChange={(event) => setVerificationMethod(event.target.value as RecoveryVerificationMethod | '')}
              >
                <option value="">{t('admin.accountRecovery.methodPlaceholder')}</option>
                {VERIFICATION_METHOD_VALUES.map((method) => (
                  <option key={method} value={method}>
                    {t(`admin.accountRecovery.methods.${method}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field>
              <FieldLabel htmlFor="recovery-reason">{t('admin.accountRecovery.reasonLabel')}</FieldLabel>
              <Input
                id="recovery-reason"
                maxLength={500}
                placeholder={t('admin.accountRecovery.reasonPlaceholder')}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
            <label className="mfa-check-row" htmlFor="recovery-identity-checked">
              <input
                id="recovery-identity-checked"
                type="checkbox"
                checked={identityChecked}
                onChange={(event) => setIdentityChecked(event.target.checked)}
              />
              <span>{t('admin.accountRecovery.attestIdentity')}</span>
            </label>
            <label className="mfa-check-row" htmlFor="recovery-contact-notified">
              <input
                id="recovery-contact-notified"
                type="checkbox"
                checked={contactNotified}
                onChange={(event) => setContactNotified(event.target.checked)}
              />
              <span>{t('admin.accountRecovery.attestContact')}</span>
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={createMutation.isPending} onClick={() => setScheduleOpen(false)}>
                {t('twoStep.cancel')}
              </Button>
              <Button type="submit" variant="destructive" disabled={createMutation.isPending}>
                {createMutation.isPending ? t('twoStep.checking') : t('admin.accountRecovery.scheduleButton')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelTarget !== null} onOpenChange={(next) => { if (!next && !cancelMutation.isPending) setCancelTarget(null) }}>
        <DialogContent className="mfa-dialog-content">
          <DialogHeader>
            <DialogTitle>{t('twoStep.recovery.cancelTitle')}</DialogTitle>
            <DialogDescription>
              {cancelTarget
                ? t('admin.accountRecovery.ownerCancelDescription', { ref: cancelTarget.referenceCode })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <form className="mfa-form" onSubmit={(event) => void handleOwnerCancel(event)} noValidate>
            {cancelError && <p className="mfa-status is-danger" role="alert">{cancelError}</p>}
            <Field>
              <FieldLabel htmlFor="recovery-cancel-reason">{t('admin.accountRecovery.cancelReasonOptional')}</FieldLabel>
              <Input
                id="recovery-cancel-reason"
                maxLength={500}
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
              />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={cancelMutation.isPending} onClick={() => setCancelTarget(null)}>
                {t('twoStep.recovery.keepWaiting')}
              </Button>
              <Button type="submit" variant="destructive" disabled={cancelMutation.isPending}>
                {cancelMutation.isPending ? t('twoStep.recovery.cancelling') : t('twoStep.recovery.cancelButton')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
