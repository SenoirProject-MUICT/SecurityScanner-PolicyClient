import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ExternalLink } from 'lucide-react'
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
import { Switch } from '@/components/ui/switch'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { formatTime } from '@/libs/format'
import { usePlatformMaintenance, useSetPlatformMaintenance } from '@/libs/platform/hooks'
import { useUpdateStore } from '@/stores/update-store'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { useReportDirty } from '../../settings-context'
import { AdminLostAccess } from './admin-lost-access'
import { MaintenanceReturnTime } from './maintenance-return-time'
import { readReturnTime, resolveReturnTime, type ReturnTimeDraft } from './maintenance-return-time-value'
import { RecentChanges } from './recent-changes'
import './admin.css'

const MAX_MESSAGE = 280

type DraftFields = {
  message?: string
  backAt?: ReturnTimeDraft
  note?: string
}

function formatStartedSince(iso: string | null, t: TFunction<'settings'>): string {
  if (!iso) return t('admin.maintenance.onOnlyYou')
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return t('admin.maintenance.onOnlyYou')
  const time = formatTime(date)
  const mins = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000))
  const dur = mins < 1 ? t('admin.maintenance.justNow') : mins === 1 ? t('admin.maintenance.oneMinute') : mins < 60 ? t('admin.maintenance.minutes', { count: mins }) : t('admin.maintenance.hoursMinutes', { hours: Math.floor(mins / 60), minutes: mins % 60 })
  return t('admin.maintenance.onSince', { time, duration: dur })
}

function formatBackAround(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return formatTime(date)
}

export default function AdminMaintenanceSection() {
  const { t } = useTranslation('settings')
  const query = usePlatformMaintenance()
  const save = useSetPlatformMaintenance()
  const updateJob = useUpdateStore((state) => state.job)
  const reportDirty = useReportDirty()

  const [draft, setDraft] = useState<DraftFields>({})
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [lostAccess, setLostAccess] = useState(false)

  const switchId = useId()
  const messageId = useId()
  const backAtId = useId()
  const noteId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const backAtTriggerRef = useRef<HTMLButtonElement>(null)

  const saved = query.data
  const message = draft.message ?? saved?.message ?? ''
  const backAt = draft.backAt ?? readReturnTime(saved?.backAt)
  const { iso: backAtIso, error: backAtError } = resolveReturnTime(backAt, saved?.backAt)
  const note = draft.note ?? saved?.note ?? ''

  const dirty = Boolean(
    saved &&
      (message !== saved.message ||
        backAtError ||
        backAtIso !== saved.backAt ||
        note !== (saved.note ?? '')),
  )

  useEffect(() => { reportDirty(dirty) }, [dirty, reportDirty])
  useEffect(() => () => reportDirty(false), [reportDirty])

  const header = <SectionHeader section={sectionById('admin-maintenance')} />

  if (lostAccess || (query.error instanceof ApiError && query.error.status === HttpStatus.Forbidden)) {
    return (
      <>
        {header}
        <AdminLostAccess />
      </>
    )
  }

  if (query.isPending) {
    return (
      <>
        {header}
        <div className="adm-skeleton" aria-busy="true">
          <span className="sr-only">{t('admin.maintenance.loading')}</span>
          <i /><i /><i />
        </div>
      </>
    )
  }

  if (query.isError || !saved) {
    return (
      <>
        {header}
        <div className="so-plain" role="alert">
          <h3>{t('admin.maintenance.loadError')}</h3>
          <p>{t('admin.maintenance.loadErrorBody')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t('admin.maintenance.tryAgain')}
          </Button>
        </div>
      </>
    )
  }

  const updateRunning = Boolean(updateJob)

  function validateBackAt() {
    if (!backAtError) return true
    setFieldErrors((current) => ({ ...current, backAt: backAtError }))
    backAtTriggerRef.current?.focus()
    return false
  }

  function submitState(nextEnabled: boolean, announce: string) {
    if (!saved || save.isPending || !validateBackAt()) return
    setFieldErrors({})
    setFormError('')
    setConflict(false)
    save.mutate(
      {
        enabled: nextEnabled,
        message,
        backAt: backAtIso,
        note: note.trim() || null,
        version: saved.version,
      },
      {
        onSuccess: () => {
          setDraft({})
          setConfirmOpen(false)
          setStatusMessage(announce)
        },
        onError: (cause) => {
          setConfirmOpen(false)
          if (cause instanceof ApiError) {
            if (cause.status === HttpStatus.Forbidden) {
              setLostAccess(true)
              return
            }
            if (cause.status === HttpStatus.Conflict) {
              setConflict(true)
              setFormError(cause.message || t('admin.maintenance.changedElsewhere'))
              return
            }
            if (cause.status === HttpStatus.UnprocessableEntity && cause.fields) {
              setFieldErrors(cause.fields)
              if (cause.fields.message) messageRef.current?.focus()
              else if (cause.fields.backAt) backAtTriggerRef.current?.focus()
              return
            }
          }
          setFormError(t('admin.maintenance.genericError'))
        },
      },
    )
  }

  function handleSwitchChange(checked: boolean) {
    if (updateRunning || save.isPending || !validateBackAt()) return
    if (checked) {
      setConfirmOpen(true)
    } else {
      submitState(false, t('admin.maintenance.offAnnounce'))
    }
  }

  const backAroundText = formatBackAround(backAtIso)
  const previewParams = new URLSearchParams({
    preview: '1',
    message: message.trim().slice(0, MAX_MESSAGE),
    backAt: backAtIso ?? '',
  })
  const previewHref = `/maintenance?${previewParams.toString()}`

  return (
    <>
      {header}
      <div className="settings-section-rows">
        <SettingsRow
          rowId="maintenance-mode"
          label={t('admin.maintenance.modeLabel')}
          help={saved.enabled ? formatStartedSince(saved.startedAt, t) : t('admin.maintenance.helpOff')}
          htmlFor={switchId}
        >
          <div>
            <div className="adm-switch-row">
              <Switch
                id={switchId}
                aria-label={t('admin.maintenance.modeLabel')}
                checked={saved.enabled}
                disabled={updateRunning || save.isPending}
                onCheckedChange={handleSwitchChange}
              />
              {saved.enabled ? (
                <span className="adm-status is-warning">
                  <span className="adm-status-dot" aria-hidden="true" />
                  {save.isPending ? t('admin.maintenance.saving') : t('admin.maintenance.on')}
                </span>
              ) : (
                <span className="adm-status-muted">{save.isPending ? t('admin.maintenance.saving') : t('admin.maintenance.off')}</span>
              )}
            </div>
            {updateRunning && (
              <p className="adm-disabled-note">
                {t('admin.maintenance.lockedWhileUpdate')}
              </p>
            )}
          </div>
        </SettingsRow>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          submitState(saved.enabled, t('admin.maintenance.savedAnnounce'))
        }}
      >
        <SettingsSection
          id="admin-maintenance-page"
          headingLevel="h3"
          title={t('admin.maintenance.pageTitle')}
          description={t('admin.maintenance.pageDescription')}
        >
          <SettingsRow
            rowId="maintenance-message"
            label={t('admin.maintenance.messageLabel')}
            help={t('admin.maintenance.messageHelp')}
            htmlFor={messageId}
            wide
          >
            <div className="adm-field-stack">
              <textarea
                ref={messageRef}
                id={messageId}
                className="adm-textarea"
                rows={3}
                value={message}
                aria-invalid={Boolean(fieldErrors.message) || undefined}
                aria-describedby={fieldErrors.message ? `${messageId}-error` : undefined}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, message: event.target.value }))
                  if (fieldErrors.message) setFieldErrors((current) => ({ ...current, message: '' }))
                }}
              />
              <div className="adm-field-meta">
                {fieldErrors.message && (
                  <p id={`${messageId}-error`} className="adm-field-error" role="alert">
                    {fieldErrors.message}
                  </p>
                )}
                <span className={`adm-char-count${message.length > MAX_MESSAGE ? ' is-over' : ''}`}>
                  {message.length} / {MAX_MESSAGE}
                </span>
              </div>
            </div>
          </SettingsRow>

          <SettingsRow
            rowId="maintenance-back-at"
            label={t('admin.maintenance.backAtLabel')}
            help={t('admin.maintenance.backAtHelp')}
            htmlFor={backAtId}
            wide
          >
            <MaintenanceReturnTime
              id={backAtId}
              value={backAt}
              error={fieldErrors.backAt}
              triggerRef={backAtTriggerRef}
              onChange={(value) => {
                setDraft((current) => ({ ...current, backAt: value }))
                if (fieldErrors.backAt) setFieldErrors((current) => ({ ...current, backAt: '' }))
              }}
            />
          </SettingsRow>

          <SettingsRow
            rowId="maintenance-note"
            label={t('admin.maintenance.noteLabel')}
            help={t('admin.maintenance.noteHelp')}
            htmlFor={noteId}
            wide
          >
            <div className="adm-field-stack">
              <input
                id={noteId}
                type="text"
                maxLength={280}
                placeholder={t('admin.maintenance.notePlaceholder')}
                className="adm-input"
                value={note}
                aria-invalid={Boolean(fieldErrors.note) || undefined}
                aria-describedby={fieldErrors.note ? `${noteId}-error` : undefined}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, note: event.target.value }))
                  if (fieldErrors.note) setFieldErrors((current) => ({ ...current, note: '' }))
                }}
              />
              {fieldErrors.note && (
                <p id={`${noteId}-error`} className="adm-field-error" role="alert">
                  {fieldErrors.note}
                </p>
              )}
            </div>
          </SettingsRow>
        </SettingsSection>

        <div className="adm-maint-actions">
          {(dirty || saved.enabled) && (
            <Button type="submit" size="sm" disabled={save.isPending}>
              {save.isPending ? t('admin.maintenance.saving') : t('admin.maintenance.savePage')}
            </Button>
          )}
          {backAtError ? (
            <button type="button" className="adm-preview-link cursor-pointer" onClick={validateBackAt}>
              {t('admin.maintenance.preview')}
              <ExternalLink aria-hidden="true" strokeWidth={1.75} />
            </button>
          ) : (
            <a className="adm-preview-link" href={previewHref} target="_blank" rel="noopener noreferrer">
              {t('admin.maintenance.preview')}
              <ExternalLink aria-hidden="true" strokeWidth={1.75} />
            </a>
          )}
        </div>

        {formError && (
          <div className="adm-inline-alert" role="alert">
            <span>{formError}</span>
            {conflict && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDraft({})
                  setFormError('')
                  setConflict(false)
                  void query.refetch()
                }}
              >
                {t('admin.maintenance.reload')}
              </Button>
            )}
          </div>
        )}
      </form>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent initialFocus={cancelRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('admin.maintenance.confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('admin.maintenance.confirmBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="adm-confirm-quote">
            “{message.trim() || saved.message}”
            {backAroundText && (
              <span className="adm-confirm-when">{t('admin.maintenance.confirmQuoteBack', { time: backAroundText })}</span>
            )}
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelRef}>{t('admin.maintenance.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={save.isPending}
              onClick={() => submitState(true, t('admin.maintenance.onAnnounce'))}
            >
              {save.isPending ? t('admin.maintenance.saving') : t('admin.maintenance.turnOn')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <p className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>

      <RecentChanges area="maintenance" />
    </>
  )
}
