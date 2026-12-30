import { useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { acceptAccountDeletion, confirmAccountDeletion } from '@/libs/account-deletion/hooks'
import { classifyAccountDeletionError, isTotpCode, looksLikeBackupCode } from '@/libs/account-deletion/errors'
import type { AccountDeletionAccepted, AccountDeletionBlocker, AccountDeletionConfirmation } from '@/libs/account-deletion/types'

type BlockerHandler = (blockers: AccountDeletionBlocker[], revision?: number) => void

type ConfirmDialogProps = {
  name: string
  email: string
  revision: number
  initialError: string
  onClose: () => void
  onConfirmed: (confirmation: AccountDeletionConfirmation, revision: number) => void
  onBlockers: BlockerHandler
  onChanged: () => void
  onInProgress: () => void
}

export function ConfirmIdentityDialog({
  name, email, revision, initialError, onClose, onConfirmed, onBlockers, onChanged, onInProgress,
}: ConfirmDialogProps) {
  const { t } = useTranslation('settings')
  const passwordId = useId()
  const codeId = useId()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [mfaRequired, setMfaRequired] = useState(false)
  const [proofBlocked, setProofBlocked] = useState(false)
  const [error, setError] = useState(initialError)
  const [submitting, setSubmitting] = useState(false)
  const codeRef = useRef<HTMLInputElement>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    if (!password.trim()) {
      setError(t('deleteAccount.errors.password'))
      return
    }
    const trimmedCode = code.trim()
    if (mfaRequired) {
      if (!trimmedCode) {
        setError(t('deleteAccount.errors.mfaFormat'))
        return
      }
      if (looksLikeBackupCode(trimmedCode)) {
        setError(t('deleteAccount.errors.backupCode'))
        return
      }
      if (!isTotpCode(trimmedCode)) {
        setError(t('deleteAccount.errors.mfaFormat'))
        return
      }
    }
    setError('')
    setSubmitting(true)
    const submittedCode = mfaRequired && Boolean(trimmedCode)
    try {
      const result = await confirmAccountDeletion({
        currentPassword: password,
        revision,
        ...(submittedCode && trimmedCode ? { totpCode: trimmedCode } : {}),
      })
      onConfirmed(result, revision)
    } catch (cause) {
      const failure = classifyAccountDeletionError(cause)
      if (failure.kind === 'mfa_required') {
        if (submittedCode) {
          // The server still refuses after a fresh code: stop asking for another one and say so.
          setProofBlocked(true)
          setError('')
        } else {
          setMfaRequired(true)
          setError(t('deleteAccount.errors.mfaRequired'))
          window.setTimeout(() => codeRef.current?.focus(), 0)
        }
      } else if (failure.kind === 'password') {
        setError(t('deleteAccount.errors.password'))
      } else if (failure.kind === 'mfa_invalid') {
        setError(t('deleteAccount.errors.mfaInvalid'))
      } else if (failure.kind === 'blockers') {
        onBlockers(failure.blockers ?? [], failure.revision)
      } else if (failure.kind === 'revision') {
        onChanged()
      } else if (failure.kind === 'in_progress') {
        onInProgress()
      } else if (failure.kind === 'rate_limited') {
        setError(t('deleteAccount.errors.rateLimited'))
      } else {
        setError(failure.message || t('deleteAccount.errors.generic'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return <AlertDialog open onOpenChange={(next) => { if (!next && !submitting) onClose() }}>
    <AlertDialogContent className="delete-account-dialog">
      <AlertDialogHeader>
        <AlertDialogTitle>{t('deleteAccount.confirmTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{t('deleteAccount.confirmIdentity', { name, email })}</AlertDialogDescription>
      </AlertDialogHeader>
      {proofBlocked ? <div className="delete-account-form">
        <Alert variant="destructive" className="delete-account-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{t('deleteAccount.blocked.proofUnavailable')}</AlertDescription></Alert>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>{t('deleteAccount.cancel')}</AlertDialogCancel>
        </AlertDialogFooter>
      </div> : <form className="delete-account-form" onSubmit={(event) => void submit(event)}>
        <Field>
          <FieldLabel htmlFor={passwordId}>{t('deleteAccount.passwordLabel')}</FieldLabel>
          <Input id={passwordId} type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
        </Field>
        {mfaRequired && <Field>
          <FieldLabel htmlFor={codeId}>{t('deleteAccount.codeLabel')}</FieldLabel>
          <Input ref={codeRef} id={codeId} type="text" inputMode="text" autoComplete="one-time-code" spellCheck={false} maxLength={32} placeholder="123456" value={code} onChange={(event) => setCode(event.target.value)} aria-describedby={`${codeId}-help`} />
          <p id={`${codeId}-help`} className="delete-account-help">{t('deleteAccount.codeHelp')}</p>
        </Field>}
        {error && <Alert variant="destructive" className="delete-account-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{error}</AlertDescription></Alert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting} onClick={onClose}>{t('deleteAccount.cancel')}</AlertDialogCancel>
          <Button type="submit" disabled={submitting} focusableWhenDisabled>{submitting ? t('deleteAccount.checking') : t('deleteAccount.confirmSubmit')}</Button>
        </AlertDialogFooter>
      </form>}
    </AlertDialogContent>
  </AlertDialog>
}

type FinalDialogProps = {
  confirmationToken: string
  revision: number
  onClose: () => void
  onAccepted: (accepted: AccountDeletionAccepted) => void
  onBlockers: BlockerHandler
  onChanged: () => void
  onProofRequired: () => void
}

export function FinalDeleteDialog({ confirmationToken, revision, onClose, onAccepted, onBlockers, onChanged, onProofRequired }: FinalDialogProps) {
  const { t } = useTranslation('settings')
  const fieldId = useId()
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  // One key for every retry of this confirmation, so a lost response cannot repeat the action.
  const [idempotencyKey] = useState(() => crypto.randomUUID())

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || typed !== 'DELETE') return
    setError('')
    setSubmitting(true)
    try {
      const accepted = await acceptAccountDeletion({ confirmationToken, revision, typedConfirmation: 'DELETE' }, idempotencyKey)
      onAccepted(accepted)
    } catch (cause) {
      const failure = classifyAccountDeletionError(cause)
      if (failure.kind === 'blockers') onBlockers(failure.blockers ?? [], failure.revision)
      else if (failure.kind === 'revision') onChanged()
      else if (failure.kind === 'mfa_required') onProofRequired()
      else if (failure.kind === 'in_progress') onChanged()
      else if (failure.kind === 'rate_limited') setError(t('deleteAccount.errors.rateLimited'))
      else setError(failure.message || t('deleteAccount.errors.generic'))
    } finally {
      setSubmitting(false)
    }
  }

  return <AlertDialog open onOpenChange={(next) => { if (!next && !submitting) onClose() }}>
    <AlertDialogContent className="delete-account-dialog">
      <AlertDialogHeader>
        <AlertDialogTitle>{t('deleteAccount.finalTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{t('deleteAccount.finalBody')}</AlertDialogDescription>
      </AlertDialogHeader>
      <form className="delete-account-form" onSubmit={(event) => void submit(event)}>
        <Field>
          <FieldLabel htmlFor={fieldId}>{t('deleteAccount.confirmLabel')}</FieldLabel>
          <Input id={fieldId} autoComplete="off" autoCapitalize="characters" autoFocus value={typed} onChange={(event) => setTyped(event.target.value)} />
        </Field>
        {error && <Alert variant="destructive" className="delete-account-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{error}</AlertDescription></Alert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting} onClick={onClose}>{t('deleteAccount.cancel')}</AlertDialogCancel>
          <Button type="submit" className="workspace-danger-confirm" disabled={submitting || typed !== 'DELETE'} focusableWhenDisabled>
            {submitting ? t('deleteAccount.deleting') : t('deleteAccount.finalSubmit')}
          </Button>
        </AlertDialogFooter>
      </form>
    </AlertDialogContent>
  </AlertDialog>
}
