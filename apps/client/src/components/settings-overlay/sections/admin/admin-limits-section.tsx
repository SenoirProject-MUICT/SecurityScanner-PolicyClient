import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
  label: 'admin.limits.field.emailLabel' | 'admin.limits.field.addressLabel' | 'admin.limits.field.passwordLabel' | 'admin.limits.field.windowLabel'
  help: 'admin.limits.field.emailHelp' | 'admin.limits.field.addressHelp' | 'admin.limits.field.passwordHelp' | 'admin.limits.field.windowHelp'
  unit: 'admin.limits.field.attempts' | 'admin.limits.field.minutes'
}

const FIELDS: FieldConfig[] = [
  {
    key: 'signInFailuresPerEmail',
    rowId: 'limit-email',
    inputId: 'adm-limit-email',
    label: 'admin.limits.field.emailLabel',
    help: 'admin.limits.field.emailHelp',
    unit: 'admin.limits.field.attempts',
  },
  {
    key: 'signInFailuresPerAddress',
    rowId: 'limit-address',
    inputId: 'adm-limit-address',
    label: 'admin.limits.field.addressLabel',
    help: 'admin.limits.field.addressHelp',
    unit: 'admin.limits.field.attempts',
  },
  {
    key: 'passwordChangeFailuresPerUser',
    rowId: 'limit-password',
    inputId: 'adm-limit-password',
    label: 'admin.limits.field.passwordLabel',
    help: 'admin.limits.field.passwordHelp',
    unit: 'admin.limits.field.attempts',
  },
  {
    key: 'windowMinutes',
    rowId: 'limit-window',
    inputId: 'adm-limit-window',
    label: 'admin.limits.field.windowLabel',
    help: 'admin.limits.field.windowHelp',
    unit: 'admin.limits.field.minutes',
  },
]

function validateField(raw: string, t: TFunction<'settings'>, bound?: RateLimitBound): string | null {
  const message = bound
    ? t('admin.limits.errorRange', { min: bound.min, max: bound.max })
    : t('admin.limits.errorWhole')
  if (!/^[0-9]+$/.test(raw)) return message
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || (bound && (value < bound.min || value > bound.max))) {
    return message
  }
  return null
}

function buildResetDescription(data: PlatformRateLimits, hasPendingEdits: boolean, t: TFunction<'settings'>): string {
  const changed = FIELDS.filter((field) => data.values[field.key] !== data.defaults[field.key])
  const list = changed.map((field) => t('admin.limits.resetGoesBack', { label: t(field.label), value: data.defaults[field.key] })).join(' ')
  const result = changed.length === 0
    ? t('admin.limits.resetAlreadyDefault')
    : `${list} ${t('admin.limits.resetWaiting')}`
  return hasPendingEdits ? `${result} ${t('admin.limits.resetDiscard')}` : result
}

export default function AdminLimitsSection() {
  const { t } = useTranslation('settings')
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
        <span className="sr-only">{t('admin.limits.loading')}</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '34%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '58%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '30%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '52%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '40%' }} />
      </div>
    ) : query.isError || !query.data ? (
      <PlainState
        role="alert"
        title={t('admin.limits.loadError')}
        body={t('admin.limits.loadErrorBody')}
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t('admin.limits.tryAgain')}</Button>}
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
  const { t } = useTranslation('settings')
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
    const clientError = validateField(raw, t, bound)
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
      showSavedNotice(t('admin.limits.saved'))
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
      setSaveError(t('admin.limits.saveFailed'))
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
      showSavedNotice(t('admin.limits.savedDefaults'))
    } catch (error) {
      if (isForbiddenError(error)) {
        setResetOpen(false)
        return
      }
      setResetError(t('admin.limits.resetFailed'))
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void handleSave()
  }

  return <>
    <form onSubmit={handleSubmit} noValidate>
      <SettingsSection id="adm-limits-signin" headingLevel="h3" title={t('admin.limits.signInTitle')} description="">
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
            <SettingsRow key={field.key} rowId={field.rowId} label={t(field.label)} help={t(field.help)} htmlFor={field.inputId}>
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
                  <span id={unitId} className="adm-unit">{t(field.unit)}</span>
                  {isChanged && !err && <span className="adm-dirty-mark">{t('admin.limits.changed')}</span>}
                </div>
                {err && <span id={errId} className="adm-field-error" role="alert">{err}</span>}
                <span id={metaId} className="adm-bounds">
                  {t('admin.limits.defaultValue', { value: data.defaults[field.key] })}{bound && t('admin.limits.bounds', { min: bound.min, max: bound.max })}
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
            {t('admin.limits.resetToDefaults')}
          </Button>
          {resetDisabled && (
            <p id="adm-limits-reset-reason" className="adm-limits-reset-note">
              {t('admin.limits.resetDisabledNote')}
            </p>
          )}
        </div>
      </SettingsSection>

      <SettingsSection id="adm-limits-setup" headingLevel="h3" title={t('admin.limits.setupTitle')} description={t('admin.limits.setupDescription')}>
        <SettingsRow label={t('admin.limits.perAddress')}>
          <span className="so-tabular">{t('admin.limits.attemptsPerWindow', { count: data.locked.setupCodeFailuresPerAddress })}</span>
        </SettingsRow>
        <SettingsRow label={t('admin.limits.inTotal')}>
          <span className="so-tabular">{t('admin.limits.attemptsPerWindow', { count: data.locked.setupCodeFailuresTotal })}</span>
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
          <AlertDialogTitle>{t('admin.limits.resetTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{buildResetDescription(data, dirtyCount > 0, t)}</AlertDialogDescription>
        </AlertDialogHeader>
        {resetError && <p className="adm-field-error" role="alert">{resetError}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={resetCancelRef} disabled={resetMutation.isPending}>{t('admin.limits.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            className="settings-button settings-button-primary"
            disabled={resetMutation.isPending}
            onClick={() => void handleReset()}
          >
            {resetMutation.isPending ? t('admin.limits.resetting') : t('admin.limits.resetLimits')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
