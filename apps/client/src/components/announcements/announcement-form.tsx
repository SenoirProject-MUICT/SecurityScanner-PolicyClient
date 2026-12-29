import { useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert, Megaphone, X } from 'lucide-react'
import { ChannelLogo } from '@/components/notification-channels/channel-logos'
import { ChannelStatusLabel } from '@/components/notification-channels/channel-status'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { formatShortDateTime } from '@/libs/format'
import { announcementLink } from '@/libs/announcements/selection'
import type { Announcement, AnnouncementInput, AnnouncementLevel } from '@/libs/announcements/types'
import { formatChannelHandle } from '@/libs/notification-channels/events'
import { useNotificationChannels } from '@/libs/notification-channels/hooks'
import type { ChannelProvider } from '@/libs/notification-channels/types'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { DateTimePicker } from '@/components/ui/date-time-picker'
import { joinDayTime, localClock, localDay, sameLocalMinute, type AnnouncementDayTime } from '@/libs/announcements/datetime'
import { AnnouncementPreview } from './announcement-preview'
import '@/components/notification-channels/notification-channels.css'

const day = 86_400_000
const headlineMax = 90
const detailsMax = 1000
const importantMax = 14 * day
const length = (value: string) => Array.from(value.trim()).length
const isPast = (timestamp: number) => timestamp <= Date.now()

type FieldKey = 'headline' | 'details' | 'link' | 'start' | 'end'

function FieldError({ id, message }: { id: string; message: string }) {
  return <p id={id} className="announcement-field-error" role="alert">
    <CircleAlert aria-hidden="true" /><span>{message}</span>
  </p>
}

function ChoiceDrawing({ window: windowChoice }: { window: boolean }) {
  return <svg className="announcement-mini" viewBox="0 0 92 58" aria-hidden="true">
    <rect x=".75" y=".75" width="90.5" height="56.5" rx="6" className="f" />
    {windowChoice
      ? <>
        <path d="M.75 11.5V6.75a6 6 0 0 1 6-6h78.5a6 6 0 0 1 6 6v4.75z" className="s" />
        <rect x="24" y="19" width="44" height="29" rx="4" className="w" />
        <path d="M30 27h22M30 33h30" className="l" />
        <rect x="48" y="39" width="14" height="4.5" rx="2" className="s" />
      </>
      : <>
        <path d="M8 13h34M8 20h52" className="l" />
        <rect x="70" y="12" width="14" height="7" rx="2.5" className="w" />
        <path d="M1 28h90" className="d" />
        <path d="M8 37h40M8 45h60" className="d" />
      </>}
  </svg>
}

type Props = {
  existing?: Announcement
  reuse?: boolean
  scope: Announcement['scope']
  author: string
  members?: number | null
  onClose: () => void
  onSave: (value: AnnouncementInput) => Promise<unknown>
}

export function AnnouncementForm({ existing, reuse, scope, author, members, onClose, onSave }: Props) {
  const { t } = useTranslation('settings')
  const editing = Boolean(existing && !reuse)
  const id = useId()
  const [openedAt] = useState(Date.now)
  const [level, setLevel] = useState<AnnouncementLevel>(existing?.level ?? 'normal')
  const [headline, setHeadline] = useState(existing?.headline ?? '')
  const [details, setDetails] = useState(existing?.details ?? '')
  const [link, setLink] = useState(existing?.linkUrl ?? '')
  const [start, setStart] = useState<AnnouncementDayTime>(() => editing && existing
    ? { day: localDay(existing.startsAt), time: localClock(existing.startsAt) }
    : { day: localDay(openedAt), time: localClock(openedAt) })
  const [end, setEnd] = useState<AnnouncementDayTime>(() => editing && existing
    ? { day: localDay(existing.endsAt), time: localClock(existing.endsAt) }
    : { day: localDay(openedAt + 7 * day), time: localClock(openedAt + 7 * day) })
  const [reconfirm, setReconfirm] = useState(false)
  const [channelSelection, setChannelSelection] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const selectedWorkspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const workspaceId = existing?.workspaceId ?? selectedWorkspaceId
  const channelsQuery = useNotificationChannels(workspaceId, {
    enabled: scope === 'workspace' && Boolean(workspaceId),
  })
  const channels = scope === 'workspace' ? (channelsQuery.data?.items ?? []) : []
  const channelUsable = (channel: (typeof channels)[number]) => channel.status === 'active' && !channel.paused
  const channelChecked = (channel: (typeof channels)[number]) => {
    if (!channelUsable(channel)) return false
    const explicit = channelSelection[channel.id]
    if (explicit !== undefined) return explicit
    return editing && existing?.channelIds ? existing.channelIds.includes(channel.id) : true
  }
  const initialChannelIds = channels.filter((channel) => channelUsable(channel)
    && (!editing || !existing?.channelIds || existing.channelIds.includes(channel.id))).map((channel) => channel.id)
  const selectedChannelIds = channels.filter(channelChecked).map((channel) => channel.id)
  const channelSelectionChanged = selectedChannelIds.length !== initialChannelIds.length
    || selectedChannelIds.some((id, index) => id !== initialChannelIds[index])
  const selectedProviders: ChannelProvider[] = []
  for (const channel of channels) {
    if (channelChecked(channel) && !selectedProviders.includes(channel.provider)) {
      selectedProviders.push(channel.provider)
    }
  }
  const headlineRef = useRef<HTMLInputElement>(null)
  const detailsRef = useRef<HTMLTextAreaElement>(null)
  const linkRef = useRef<HTMLInputElement>(null)
  const startRef = useRef<HTMLButtonElement>(null)
  const endRef = useRef<HTMLButtonElement>(null)

  const startValue = joinDayTime(start.day, start.time)
  const endValue = joinDayTime(end.day, end.time)
  const endIso = endValue?.toISOString() ?? ''
  const scheduled = Boolean(startValue && startValue.getTime() > openedAt)
  const heading = editing ? t('announcements.form.editTitle') : t('announcements.form.writeTitle')
  const headlineLength = length(headline)
  const detailsLength = length(details)
  const people = typeof members === 'number'
    ? (members === 1 ? t('announcements.form.peopleOne') : t('announcements.form.peopleMany', { count: members }))
    : t('announcements.form.everyone')
  const footNote = startValue
    ? t(level === 'important' ? 'announcements.form.footConfirm' : 'announcements.form.footSee', { people, date: formatShortDateTime(startValue.toISOString()) })
    : ''

  function clearError(...keys: FieldKey[]) {
    setErrors((current) => {
      if (!keys.some((key) => current[key])) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })
  }

  function focusFirst(next: Partial<Record<FieldKey, string>>) {
    const first = (['headline', 'details', 'link', 'start', 'end'] as const).find((key) => next[key])
    if (first === 'headline') headlineRef.current?.focus()
    else if (first === 'details') detailsRef.current?.focus()
    else if (first === 'link') linkRef.current?.focus()
    else if (first === 'start') startRef.current?.focus()
    else if (first === 'end') endRef.current?.focus()
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const next: Partial<Record<FieldKey, string>> = {}
    if (!headlineLength) next.headline = t('announcements.form.errorHeadlineRequired')
    else if (headlineLength > headlineMax) next.headline = t('announcements.form.errorHeadlineLong')
    if (detailsLength > detailsMax) next.details = t('announcements.form.errorDetailsLong')
    if (link.trim() && !announcementLink(link.trim())) next.link = t('announcements.form.errorLink')
    if (!startValue) next.start = t('announcements.form.errorStartRequired')
    if (!endValue) next.end = t('announcements.form.errorEndRequired')
    if (startValue && endValue) {
      if (endValue.getTime() <= startValue.getTime()) next.end = t('announcements.form.errorEndAfterStart')
      else if (isPast(endValue.getTime())) next.end = t('announcements.form.errorEndFuture')
      else if (level === 'important' && endValue.getTime() - startValue.getTime() > importantMax) next.end = t('announcements.form.errorImportantMax')
    }
    if (Object.keys(next).length) {
      setErrors(next)
      setFormError('')
      focusFirst(next)
      return
    }
    const startsAt = startValue
      ? editing && existing && sameLocalMinute(start.day, start.time, existing.startsAt) ? existing.startsAt : startValue.toISOString()
      : null
    const endsAt = endValue
      ? editing && existing && sameLocalMinute(end.day, end.time, existing.endsAt) ? existing.endsAt : endValue.toISOString()
      : null
    if (!endsAt) return
    setErrors({})
    setFormError('')
    setSaving(true)
    try {
      await onSave({
        headline: headline.trim(), details: details.trim(), level, linkUrl: link.trim() || null,
        startsAt, endsAt,
        ...(editing ? { requireReconfirm: reconfirm } : {}),
        ...(scope === 'workspace' && channels.length > 0 && (!editing || channelSelectionChanged)
          ? { channelIds: selectedChannelIds }
          : {}),
      })
      onClose()
    } catch (failure) {
      setFormError(failure instanceof Error ? failure.message : t('announcements.form.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
    <DialogContent className="announcement-dialog announcement-writer" showCloseButton={false}>
      <div className="announcement-form-head">
        <div><DialogTitle className="announcement-form-title">{heading}</DialogTitle></div>
        <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" className="announcement-close" />} aria-label={t('announcements.form.close')}>
          <X aria-hidden="true" />
        </DialogClose>
      </div>
      <DialogDescription className="sr-only">{t('announcements.form.dialogDescription')}</DialogDescription>
      <form className="announcement-form" onSubmit={(event) => void save(event)} noValidate>
        <div className="announcement-form-body">
          <div className="announcement-form-grid">
            <div className="announcement-fields">
              {!editing && <fieldset className="announcement-levels">
                <legend>{t('announcements.form.importanceLegend')}</legend>
                <label className={level === 'normal' ? 'is-on' : undefined}>
                  <input type="radio" name={`${id}-level`} checked={level === 'normal'} onChange={() => setLevel('normal')} />
                  <span><b>{t('announcements.form.levelNormal')}</b><small>{t('announcements.form.levelNormalHelp')}</small></span>
                  <ChoiceDrawing window={false} />
                </label>
                <label className={level === 'important' ? 'is-on' : undefined}>
                  <input type="radio" name={`${id}-level`} checked={level === 'important'} onChange={() => setLevel('important')} />
                  <span><b><Megaphone aria-hidden="true" />{t('announcements.preview.important')}</b><small>{t('announcements.form.levelImportantHelp')}</small></span>
                  <ChoiceDrawing window />
                </label>
              </fieldset>}

              <div className="announcement-field">
                <label htmlFor={`${id}-headline`}>{t('announcements.form.headline')}</label>
                <Input
                  ref={headlineRef}
                  id={`${id}-headline`}
                  className="announcement-input"
                  value={headline}
                  placeholder={t('announcements.form.headlinePlaceholder')}
                  onChange={(event) => { setHeadline(event.target.value); clearError('headline') }}
                  aria-invalid={Boolean(errors.headline) || undefined}
                  aria-describedby={errors.headline ? `${id}-headline-error` : undefined}
                />
                <div className="announcement-field-meta">
                  {errors.headline
                    ? <FieldError id={`${id}-headline-error`} message={errors.headline} />
                    : <span />}
                  <span className="announcement-count">{headlineLength} / 90</span>
                </div>
              </div>

              <div className="announcement-field">
                <label htmlFor={`${id}-details`}>{t('announcements.form.details')} <i>{t('announcements.form.optional')}</i></label>
                <Textarea
                  ref={detailsRef}
                  id={`${id}-details`}
                  className="announcement-input announcement-textarea"
                  value={details}
                  rows={4}
                  onChange={(event) => { setDetails(event.target.value); clearError('details') }}
                  aria-invalid={Boolean(errors.details) || undefined}
                  aria-describedby={errors.details ? `${id}-details-error` : undefined}
                />
                <div className="announcement-field-meta">
                  {errors.details
                    ? <FieldError id={`${id}-details-error`} message={errors.details} />
                    : <p className="announcement-help">{t('announcements.form.plainText')}</p>}
                  <span className="announcement-count">{detailsLength} / 1,000</span>
                </div>
              </div>

              <div className="announcement-field">
                <label htmlFor={`${id}-link`}>{t('announcements.form.link')} <i>{t('announcements.form.optional')}</i></label>
                <Input
                  ref={linkRef}
                  id={`${id}-link`}
                  className="announcement-input"
                  value={link}
                  placeholder="https://"
                  maxLength={2048}
                  onChange={(event) => { setLink(event.target.value); clearError('link') }}
                  aria-invalid={Boolean(errors.link) || undefined}
                  aria-describedby={errors.link ? `${id}-link-error` : undefined}
                />
                {errors.link && <FieldError id={`${id}-link-error`} message={errors.link} />}
              </div>

              <div className="announcement-dates">
                <div className="announcement-field announcement-when">
                  <span className="announcement-label">{t('announcements.form.starts')}</span>
                  <DateTimePicker
                    id={`${id}-start`}
                    required
                    label={t('announcements.form.starts')}
                    value={start}
                    onChange={(value) => { setStart(value); clearError('start', 'end') }}
                    invalid={Boolean(errors.start)}
                    describedBy={errors.start ? `${id}-start-error` : undefined}
                    triggerRef={startRef}
                  />
                  {errors.start && <FieldError id={`${id}-start-error`} message={errors.start} />}
                </div>
                <div className="announcement-field announcement-when">
                  <span className="announcement-label">{t('announcements.form.ends')}</span>
                  <DateTimePicker
                    id={`${id}-end`}
                    required
                    label={t('announcements.form.ends')}
                    value={end}
                    onChange={(value) => { setEnd(value); clearError('end') }}
                    invalid={Boolean(errors.end)}
                    describedBy={errors.end ? `${id}-end-error` : undefined}
                    triggerRef={endRef}
                  />
                  {errors.end && <FieldError id={`${id}-end-error`} message={errors.end} />}
                </div>
              </div>

              {editing && level === 'important' && existing?.level === 'important' && <label className="announcement-checkbox">
                <input type="checkbox" checked={reconfirm} onChange={(event) => setReconfirm(event.target.checked)} />
                <span><strong>{t('announcements.form.askAgain')}</strong><small>{t('announcements.form.askAgainHelp')}</small></span>
              </label>}

              {channels.length > 0 && (
                <fieldset className="announcement-also">
                  <legend>{t('announcements.form.alsoSendTo')}</legend>
                  <div className="announcement-also-list">
                    {channels.map((channel) => {
                      const usable = channelUsable(channel)
                      const checked = channelChecked(channel)
                      return (
                        <label
                          key={channel.id}
                          className={`announcement-also-item${usable ? '' : ' is-disabled'}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!usable}
                            onChange={(event) => {
                              const nextChecked = event.target.checked
                              setChannelSelection((current) => ({ ...current, [channel.id]: nextChecked }))
                            }}
                          />
                          <ChannelLogo provider={channel.provider} size={16} />
                          <span className="announcement-also-name">{formatChannelHandle(channel.label)}</span>
                          {!usable && <ChannelStatusLabel channel={channel} />}
                        </label>
                      )
                    })}
                  </div>
                  <p className="announcement-help">{t('announcements.form.alsoNote')}</p>
                </fieldset>
              )}
            </div>
            <AnnouncementPreview
              level={level}
              headline={headline}
              details={details}
              linkUrl={link}
              startsAt={startValue?.toISOString() ?? ''}
              endsAt={endIso}
              author={author}
              scope={scope}
              providers={selectedProviders}
            />
          </div>
          {formError && <p className="announcement-error" role="alert">{formError}</p>}
        </div>
        <div className="announcement-form-foot">
          <p className="announcement-foot-note">{footNote}</p>
          <Button type="button" variant="outline" className="announcement-foot-button" onClick={onClose} disabled={saving}>{t('announcements.form.cancel')}</Button>
          <Button type="submit" className="announcement-foot-button" aria-disabled={saving}>{editing ? t('announcements.form.saveChanges') : scheduled ? t('announcements.form.schedule') : t('announcements.form.publish')}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
