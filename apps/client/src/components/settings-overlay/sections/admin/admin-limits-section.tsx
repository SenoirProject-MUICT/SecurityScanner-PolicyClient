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
import type { PlatformRateLimits, RateLimitKey, RateLimitValues } from '@/libs/platform/types'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { useReportDirty } from '../../settings-context'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import { AdminSaveBar } from './save-bar'
import './admin.css'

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

function validateField(raw: string, min: number, max: number): string | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return `Enter a whole number from ${min} to ${max}.`
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return `Enter a whole number from ${min} to ${max}.`
  }
  return null
}

function buildResetDescription(data: PlatformRateLimits): string {
  const changed = FIELDS.filter((field) => data.values[field.key] !== data.defaults[field.key])
  if (changed.length === 0) {
    return 'All limits are already at their defaults.'
  }
  const list = changed.map((field) => `${field.label} goes back to ${data.defaults[field.key]}.`).join(' ')
  return `${list} Anyone who is waiting now keeps waiting until their window ends.`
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
    const bound = data.bounds[field.key]
    const clientError = bound ? validateField(raw, bound.min, bound.max) : null
    const err = clientError ?? serverErrors[field.key] ?? null
    if (err) fieldErrors[field.key] = err
    const serverText = String(data.values[field.key])
    if (raw.trim() !== serverText) {
      dirtyCount += 1
      if (!clientError) changedValues[field.key] = Number(raw.trim())
    }
  }

  useEffect(() => {
    reportDirty(dirtyCount > 0)
  }, [dirtyCount, reportDirty])

  const hasOverrides = FIELDS.some((field) => data.values[field.key] !== data.defaults[field.key])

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
          const bound = data.bounds[field.key]
          const err = fieldErrors[field.key]
          const isChanged = raw.trim() !== String(data.values[field.key])
          const metaId = `${field.inputId}-meta`
          const errId = `${field.inputId}-error`
          return (
            <SettingsRow key={field.key} rowId={field.rowId} label={field.label} help={field.help} htmlFor={field.inputId}>
              <div className="adm-col">
                <div className="adm-num-row">
                  <input
                    ref={(node) => { inputRefs.current[field.key] = node }}
                    id={field.inputId}
                    type="number"
                    inputMode="numeric"
                    min={bound?.min}
                    max={bound?.max}
                    step={1}
                    className="adm-num-input"
                    value={raw}
                    aria-invalid={err ? true : undefined}
                    aria-describedby={err ? `${errId} ${metaId}` : metaId}
                    onChange={(event) => handleFieldChange(field.key, event.target.value)}
                  />
                  <span className="adm-unit">{field.unit}</span>
                  {isChanged && !err && <span className="adm-dirty-mark">Changed</span>}
                </div>
                {err && <span id={errId} className="adm-field-error" role="alert">{err}</span>}
                <span id={metaId} className="adm-bounds">
                  Default {data.defaults[field.key]} · {bound?.min} to {bound?.max}
                </span>
              </div>
            </SettingsRow>
          )
        })}
      </SettingsSection>

      <SettingsSection id="adm-limits-setup" headingLevel="h3" title="Setup code" description="Fixed, because they protect the first-run claim.">
        <SettingsRow label="Per network address">
          <span className="so-tabular">{data.locked.setupCodeFailuresPerAddress} attempts per 15 minutes</span>
        </SettingsRow>
        <SettingsRow label="In total">
          <span className="so-tabular">{data.locked.setupCodeFailuresTotal} attempts per 15 minutes</span>
        </SettingsRow>
      </SettingsSection>

      <div className="adm-block">
        <Button
          ref={resetTriggerRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={!hasOverrides && dirtyCount === 0}
          onClick={() => { setResetError(null); setResetOpen(true) }}
        >
          Reset to defaults…
        </Button>
      </div>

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
          <AlertDialogTitle>Reset all limits to their defaults?</AlertDialogTitle>
          <AlertDialogDescription>{buildResetDescription(data)}</AlertDialogDescription>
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
