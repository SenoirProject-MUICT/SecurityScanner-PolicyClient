import { useEffect, useId, useRef, useState } from 'react'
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
import { usePlatformMaintenance, useSetPlatformMaintenance } from '@/libs/platform/hooks'
import { useUpdateStore } from '@/stores/update-store'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { useReportDirty } from '../../settings-context'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'

const GENERIC_SAVE_ERROR = 'Couldn’t save. Check your connection and try again.'
const MAX_MESSAGE = 280

type DraftFields = {
  message?: string
  backAtInput?: string
  note?: string
}

function isoToLocalInput(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function localInputToIso(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const date = new Date(trimmed)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function formatStartedSince(iso: string | null): string {
  if (!iso) return 'On. Only you can use Zentra.'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'On. Only you can use Zentra.'
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
  const mins = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000))
  const dur = mins < 1 ? 'just now' : mins === 1 ? '1 minute' : mins < 60 ? `${mins} minutes` : `${Math.floor(mins / 60)}h ${mins % 60}m`
  return `On since ${time} (${dur}). Only you can use Zentra.`
}

function formatBackAround(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}

export default function AdminMaintenanceSection() {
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
  const backAtRef = useRef<HTMLInputElement>(null)

  const saved = query.data
  const savedBackAtInput = isoToLocalInput(saved?.backAt ?? null)
  const message = draft.message ?? saved?.message ?? ''
  const backAtInput = draft.backAtInput ?? savedBackAtInput
  const note = draft.note ?? saved?.note ?? ''

  const dirty = Boolean(
    saved &&
      (message !== saved.message ||
        backAtInput !== savedBackAtInput ||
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
          <span className="sr-only">Loading maintenance settings</span>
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
          <h3>Couldn’t load maintenance settings</h3>
          <p>Check your connection and try again.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      </>
    )
  }

  const updateRunning = Boolean(updateJob)

  function submitState(nextEnabled: boolean, announce: string) {
    if (!saved || save.isPending) return
    setFieldErrors({})
    setFormError('')
    setConflict(false)
    save.mutate(
      {
        enabled: nextEnabled,
        message,
        backAt: localInputToIso(backAtInput),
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
              setFormError(cause.message || 'Maintenance settings changed in another session. Reload and try again.')
              return
            }
            if (cause.status === HttpStatus.UnprocessableEntity && cause.fields) {
              setFieldErrors(cause.fields)
              if (cause.fields.message) messageRef.current?.focus()
              else if (cause.fields.backAt) backAtRef.current?.focus()
              return
            }
          }
          setFormError(GENERIC_SAVE_ERROR)
        },
      },
    )
  }

  function handleSwitchChange(checked: boolean) {
    if (updateRunning || save.isPending) return
    if (checked) {
      setConfirmOpen(true)
    } else {
      submitState(false, 'Maintenance mode is off.')
    }
  }

  const backAtIso = localInputToIso(backAtInput)
  const backAroundText = formatBackAround(backAtIso)
  const previewParams = new URLSearchParams({ preview: '1' })
  if (message.trim()) previewParams.set('message', message.trim().slice(0, MAX_MESSAGE))
  if (backAtIso) previewParams.set('backAt', backAtIso)
  const previewHref = `/maintenance?${previewParams.toString()}`

  return (
    <>
      {header}
      <div className="settings-section-rows">
        <SettingsRow
          rowId="maintenance-mode"
          label="Maintenance mode"
          help={saved.enabled ? formatStartedSince(saved.startedAt) : 'Off. Everyone can use Zentra.'}
          htmlFor={switchId}
        >
          <div>
            <div className="adm-switch-row">
              <Switch
                id={switchId}
                aria-label="Maintenance mode"
                checked={saved.enabled}
                disabled={updateRunning || save.isPending}
                onCheckedChange={handleSwitchChange}
              />
              {saved.enabled ? (
                <span className="adm-status is-warning">
                  <span className="adm-status-dot" aria-hidden="true" />
                  {save.isPending ? 'Saving…' : 'On'}
                </span>
              ) : (
                <span className="adm-status-muted">{save.isPending ? 'Saving…' : 'Off'}</span>
              )}
            </div>
            {updateRunning && (
              <p className="adm-disabled-note">
                Maintenance mode is locked while an update is running.
              </p>
            )}
          </div>
        </SettingsRow>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          submitState(saved.enabled, 'Maintenance page saved.')
        }}
      >
        <SettingsSection
          id="admin-maintenance-page"
          headingLevel="h3"
          title="Maintenance page"
          description="What everyone else sees while it’s on."
        >
          <SettingsRow
            rowId="maintenance-message"
            label="Message"
            help="Plain text, up to 280 characters."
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
            label="Back around"
            help="Optional. Shown in each person’s own time."
            htmlFor={backAtId}
            wide
          >
            <div className="adm-field-stack">
              <input
                ref={backAtRef}
                id={backAtId}
                type="datetime-local"
                className="adm-input adm-input-time"
                value={backAtInput}
                aria-invalid={Boolean(fieldErrors.backAt) || undefined}
                aria-describedby={fieldErrors.backAt ? `${backAtId}-error` : undefined}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, backAtInput: event.target.value }))
                  if (fieldErrors.backAt) setFieldErrors((current) => ({ ...current, backAt: '' }))
                }}
              />
              {fieldErrors.backAt && (
                <p id={`${backAtId}-error`} className="adm-field-error" role="alert">
                  {fieldErrors.backAt}
                </p>
              )}
            </div>
          </SettingsRow>

          <SettingsRow
            rowId="maintenance-note"
            label="Note"
            help="Optional. Only platform owners see it, in Recent changes."
            htmlFor={noteId}
            wide
          >
            <div className="adm-field-stack">
              <input
                id={noteId}
                type="text"
                maxLength={280}
                placeholder="Why it’s on, for the record"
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
              {save.isPending ? 'Saving…' : 'Save page'}
            </Button>
          )}
          <a
            className="adm-preview-link"
            href={previewHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            Preview the maintenance page
            <ExternalLink aria-hidden="true" strokeWidth={1.75} />
          </a>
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
                Reload
              </Button>
            )}
          </div>
        )}
      </form>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent initialFocus={cancelRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn on maintenance mode?</AlertDialogTitle>
            <AlertDialogDescription>
              Everyone except you sees the maintenance page within a minute and can’t use Zentra
              until you turn it off. Pull request checks from GitHub keep running.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="adm-confirm-quote">
            “{message.trim() || saved.message}”
            {backAroundText && (
              <span className="adm-confirm-when"> Back around {backAroundText}.</span>
            )}
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelRef}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={save.isPending}
              onClick={() => submitState(true, 'Maintenance mode is on.')}
            >
              {save.isPending ? 'Saving…' : 'Turn on maintenance mode'}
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
