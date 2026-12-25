import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { InputNumber } from '@/components/ui/input-number'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { ApiError, HttpStatus } from '@/libs/api/client'
import {
  isForbiddenError,
  usePlatformRateLimits,
  useResetPlatformRateLimits,
  useSavePlatformRateLimits,
} from '@/libs/platform/hooks'
import type { PlatformRateLimits, RateLimitBound, RateLimitKey, RateLimitValues } from '@/libs/platform/types'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { useReportDirty } from '../../settings-context'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import { AdminSaveBar } from './save-bar'
import './admin.css'
import '@/components/settings/settings-button.css'

type FieldConfig = {
  key: RateLimitKey
  rowId: string
  inputId: string
  label: string
  help: string
  unit: string
}

const FIELDS: FieldConfig[] = [
  {
    key: 'signInFailuresPerEmail',
    rowId: 'limit-email',
    inputId: 'adm-limit-email',
    label: 'Failed sign-ins per email',
    help: 'Then that email waits until the window ends.',
    unit: 'attempts',
  },
  {
    key: 'signInFailuresPerAddress',
    rowId: 'limit-address',
    inputId: 'adm-limit-address',
    label: 'Failed sign-ins per network address',
    help: 'Covers many emails tried from one place.',
    unit: 'attempts',
  },
  {
    key: 'passwordChangeFailuresPerUser',
    rowId: 'limit-password',
    inputId: 'adm-limit-password',
    label: 'Failed password changes per account',
    help: 'When someone signed in enters the wrong current password.',
    unit: 'attempts',
  },
  {
    key: 'windowMinutes',
    rowId: 'limit-window',
    inputId: 'adm-limit-window',
    label: 'Window',
    help: 'How long failed attempts are counted.',
    unit: 'minutes',
  },
]

function validateField(raw: string, bound?: RateLimitBound): string | null {
  const message = bound
    ? `Enter a whole number from ${bound.min} to ${bound.max}.`
    : 'Enter a whole number.'
  if (!/^[0-9]+$/.test(raw)) return message
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || (bound && (value < bound.min || value > bound.max))) {
    return message
  }
  return null
}

function buildResetDescription(data: PlatformRateLimits, hasPendingEdits: boolean): string {
  const changed = FIELDS.filter((field) => data.values[field.key] !== data.defaults[field.key])
  const list = changed.map((field) => `${field.label} goes back to ${data.defaults[field.key]}.`).join(' ')
  const result = changed.length === 0
    ? 'The saved limits are already at their defaults.'
    : `${list} Anyone who is waiting now keeps waiting until their window ends.`
  return hasPendingEdits ? `${result} This will discard your unsaved edits.` : result
}

export default function AdminLimitsSection() {
  const section = sectionById('admin-limits')
  const query = usePlatformRateLimits()
  const reportDirty = useReportDirty()

  useEffect(() => () => reportDirty(false), [reportDirty])

  if (query.isError && isForbiddenError(query.error)) {
    return <AdminLostAccess />
  }

  return <>
    <SectionHeader section={section} />
    {query.isPending ? (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">Loading rate limits</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '34%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '58%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '30%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '52%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '40%' }} />
      </div>
    ) : query.isError || !query.data ? (
      <PlainState
        role="alert"
        title="Couldn’t load rate limits"
        body="Zentra keeps using the current limits."
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>}
      />
    ) : (
      <RateLimitsForm data={query.data} onReload={() => query.refetch()} />
    )}
    <RecentChanges area="limits" />
  </>
}

function RateLimitsForm({
  data,
  onReload,
}: {
  data: PlatformRateLimits
  onReload: () => Promise<unknown>
}) {
  const reportDirty = useReportDirty()
  const saveMutation = useSavePlatformRateLimits()
  const resetMutation = useResetPlatformRateLimits()

  const [drafts, setDrafts] = useState<Partial<Record<RateLimitKey, string>>>({})
  const [serverErrors, setServerErrors] = useState<Partial<Record<RateLimitKey, string>>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)

  const savedTimerRef = useRef<number | undefined>(undefined)
  const inputRefs = useRef<Partial<Record<RateLimitKey, HTMLInputElement | null>>>({})
  const resetCancelRef = useRef<HTMLButtonElement>(null)
  const resetTriggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => () => window.clearTimeout(savedTimerRef.current), [])

  const getValueText = (key: RateLimitKey) => drafts[key] ?? String(data.values[key])

  const fieldErrors: Partial<Record<RateLimitKey, string>> = {}
  const changedValues: Partial<RateLimitValues> = {}
  let dirtyCount = 0

  for (const field of FIELDS) {
    const raw = getValueText(field.key)
    const bound = data.bounds?.[field.key]
    const clientError = validateField(raw, bound)
    const err = clientError ?? serverErrors[field.key] ?? null
    if (err) fieldErrors[field.key] = err
    const serverText = String(data.values[field.key])
    if (raw !== serverText) {
      dirtyCount += 1
      if (!err) changedValues[field.key] = Number(raw)
    }
  }

  useEffect(() => {
    reportDirty(dirtyCount > 0)
  }, [dirtyCount, reportDirty])

  const hasOverrides = FIELDS.some((field) => data.values[field.key] !== data.defaults[field.key])
  const resetDisabled = !hasOverrides && dirtyCount === 0

  function handleFieldChange(key: RateLimitKey, nextValue: string) {
    setDrafts((current) => ({ ...current, [key]: nextValue }))
    setServerErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
    setSaveError(null)
    setConflict(false)
    setSavedMessage(null)
  }

  function handleDiscard() {
    setDrafts({})
    setServerErrors({})
    setSaveError(null)
    setConflict(false)
    setSavedMessage(null)
  }

  function showSavedNotice(message: string) {
    window.clearTimeout(savedTimerRef.current)
    setSavedMessage(message)
    savedTimerRef.current = window.setTimeout(() => setSavedMessage(null), 3000)
  }

  async function handleSave() {
    if (saveMutation.isPending) return
    // Focus the first invalid field and do not send.
    for (const field of FIELDS) {
      if (fieldErrors[field.key]) {
        inputRefs.current[field.key]?.focus()
        return
      }
    }
    if (Object.keys(changedValues).length === 0) return

    setSaveError(null)
    setConflict(false)
    setSavedMessage(null)
    try {
      await saveMutation.mutateAsync({ values: changedValues, version: data.version })
      setDrafts({})
      setServerErrors({})
      showSavedNotice('Saved. New limits apply now.')
    } catch (error) {
      if (isForbiddenError(error)) return
      if (error instanceof ApiError) {
        if (error.status === HttpStatus.Conflict) {
          setConflict(true)
          return
        }
        if (error.status === HttpStatus.UnprocessableEntity && error.fields) {
          const mapped: Partial<Record<RateLimitKey, string>> = {}
          for (const field of FIELDS) {
            if (error.fields[field.key]) mapped[field.key] = error.fields[field.key]
          }
          setServerErrors(mapped)
          const firstInvalid = FIELDS.find((field) => mapped[field.key])
          if (firstInvalid) inputRefs.current[firstInvalid.key]?.focus()
          return
        }
      }
      setSaveError('Couldn’t save. Check your connection and try again.')
    }
  }

  async function handleReload() {
    setConflict(false)
    setSaveError(null)
    setServerErrors({})
    setDrafts({})
    await onReload()
  }

  async function handleReset() {
    if (resetMutation.isPending) return
    setResetError(null)
    try {
      await resetMutation.mutateAsync()
      setDrafts({})
      setServerErrors({})
      setConflict(false)
      setSaveError(null)
      setResetOpen(false)
      showSavedNotice('Saved. Default limits apply now.')
    } catch (error) {
      if (isForbiddenError(error)) {
        setResetOpen(false)
        return
      }
      setResetError('Couldn’t reset limits. Check your connection and try again.')
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void handleSave()
  }

  return <>
    <form onSubmit={handleSubmit} noValidate>
      <SettingsSection id="adm-limits-signin" headingLevel="h3" title="Sign-in" description="">
        {FIELDS.map((field) => {
          const raw = getValueText(field.key)
          const bound = data.bounds?.[field.key]
          const err = fieldErrors[field.key]
          const isChanged = raw !== String(data.values[field.key])
          const unitId = `${field.inputId}-unit`
          const metaId = `${field.inputId}-meta`
          const errId = `${field.inputId}-error`
          const describedBy = `${unitId} ${metaId}`
          return (
            <SettingsRow key={field.key} rowId={field.rowId} label={field.label} help={field.help} htmlFor={field.inputId}>
              <div className="adm-col">
                <div className="adm-num-row">
                  <InputNumber
                    ref={(node) => { inputRefs.current[field.key] = node }}
                    id={field.inputId}
                    className="adm-num-input"
                    value={raw}
                    aria-invalid={err ? true : undefined}
                    aria-describedby={err ? `${errId} ${describedBy}` : describedBy}
                    onValueChange={(next) => handleFieldChange(field.key, next)}
                  />
                  <span id={unitId} className="adm-unit">{field.unit}</span>
                  {isChanged && !err && <span className="adm-dirty-mark">Changed</span>}
                </div>
                {err && <span id={errId} className="adm-field-error" role="alert">{err}</span>}
                <span id={metaId} className="adm-bounds">
                  Default {data.defaults[field.key]}{bound && ` · ${bound.min} to ${bound.max}`}
                </span>
              </div>
            </SettingsRow>
          )
        })}
        <div className="adm-limits-reset">
          <Button
            ref={resetTriggerRef}
            type="button"
            variant="outline"
            size="sm"
            className="aria-disabled:opacity-50 max-md:h-11"
            disabled={resetDisabled}
            focusableWhenDisabled
            aria-describedby={resetDisabled ? 'adm-limits-reset-reason' : undefined}
            onClick={() => { setResetError(null); setResetOpen(true) }}
          >
            Reset to defaults…
          </Button>
          {resetDisabled && (
            <p id="adm-limits-reset-reason" className="adm-limits-reset-note">
              All editable limits are already at their defaults.
            </p>
          )}
        </div>
      </SettingsSection>

      <SettingsSection id="adm-limits-setup" headingLevel="h3" title="Setup code" description="Fixed, because they protect the first-run claim.">
        <SettingsRow label="Per network address">
          <span className="so-tabular">{data.locked.setupCodeFailuresPerAddress} attempts per 15 minutes</span>
        </SettingsRow>
        <SettingsRow label="In total">
          <span className="so-tabular">{data.locked.setupCodeFailuresTotal} attempts per 15 minutes</span>
        </SettingsRow>
      </SettingsSection>

      <AdminSaveBar
        dirtyCount={dirtyCount}
        saving={saveMutation.isPending}
        savedMessage={savedMessage}
        conflict={conflict}
        errorMessage={saveError}
        onDiscard={handleDiscard}
        onSave={() => void handleSave()}
        onReload={() => void handleReload()}
      />
    </form>

    <AlertDialog open={resetOpen} onOpenChange={(next) => { if (!resetMutation.isPending) setResetOpen(next) }}>
      <AlertDialogContent initialFocus={resetCancelRef} finalFocus={resetTriggerRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset editable limits to their defaults?</AlertDialogTitle>
          <AlertDialogDescription>{buildResetDescription(data, dirtyCount > 0)}</AlertDialogDescription>
        </AlertDialogHeader>
        {resetError && <p className="adm-field-error" role="alert">{resetError}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={resetCancelRef} disabled={resetMutation.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="settings-button settings-button-primary"
            disabled={resetMutation.isPending}
            onClick={() => void handleReset()}
          >
            {resetMutation.isPending ? 'Resetting…' : 'Reset limits'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
