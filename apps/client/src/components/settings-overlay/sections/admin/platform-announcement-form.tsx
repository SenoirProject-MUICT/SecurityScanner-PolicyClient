import { useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert, Megaphone, X } from 'lucide-react'
import { AnnouncementContent } from '@/components/announcements/announcement-content'
import { AnnouncementIllustration } from '@/components/announcements/announcement-illustration'
import { Button } from '@/components/ui/button'
import { DateTimePicker } from '@/components/ui/date-time-picker'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { joinDayTime, localClock, localDay, sameLocalMinute, type AnnouncementDayTime } from '@/libs/announcements/datetime'
import { announcementLink } from '@/libs/announcements/selection'
import type { Announcement, AnnouncementInput, AnnouncementLevel } from '@/libs/announcements/types'
import { formatShortDateTime } from '@/libs/format'

const day = 86_400_000
const headlineMax = 90
const detailsMax = 1000
const importantMax = 14 * day
const length = (value: string) => Array.from(value.trim()).length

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

/** What everyone in every workspace sees inside Zentra, matching the reader's note or window. */
function PlatformAnnouncementPreview({ level, headline, details, linkUrl, endsAt, author }: {
  level: AnnouncementLevel
  headline: string
  details: string
  linkUrl: string
  endsAt: string
  author: string
}) {
  const { t } = useTranslation('settings')
  const title = headline.trim() || t('admin.announcementForm.headlinePlaceholder')
  const content = { scope: 'platform' as const, createdByName: author, details, linkUrl: linkUrl.trim() || null, endsAt }
  const until = endsAt && Number.isFinite(Date.parse(endsAt)) ? t('admin.announcementForm.untilSuffix', { time: formatShortDateTime(endsAt) }) : ''

  if (level === 'important') return <section className="announcement-preview" aria-label={t('admin.announcementForm.preview')}>
    <h3>{t('admin.announcementForm.inZentra')}</h3>
    <div className="announcement-preview-frame">
      <div className="announcement-preview-strip">
        <span className="announcement-level"><Megaphone aria-hidden="true" />{t('admin.announcementForm.important')}</span>
        <p className="announcement-preview-strip-text"><strong>{title}</strong><span>{author}{until}</span></p>
        <span className="announcement-preview-read">{t('admin.announcementForm.read')}</span>
      </div>
      <div className="announcement-preview-window">
        <div className="announcement-preview-win">
          <AnnouncementIllustration className="announcement-preview-illo" />
          <h4>{title}</h4>
          <AnnouncementContent item={content} />
          <span className="announcement-preview-go">{t('admin.announcementForm.haveRead')}</span>
        </div>
      </div>
    </div>
  </section>

  return <section className="announcement-preview" aria-label={t('admin.announcementForm.preview')}>
    <h3>{t('admin.announcementForm.inZentra')}</h3>
    <div className="announcement-preview-frame">
      <div className="announcement-preview-note">
        <AnnouncementIllustration className="announcement-preview-illo" />
        <div className="announcement-preview-note-body">
          <h4>{title}</h4>
          <AnnouncementContent item={content} />
          <div className="announcement-preview-actions">
            <span className="announcement-preview-button is-secondary">{t('admin.announcementForm.readMore')}</span>
            <span className="announcement-preview-button">{t('admin.announcementForm.gotIt')}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
}

type Props = {
  existing?: Announcement
  reuse?: boolean
  author: string
  onClose: () => void
  onSave: (value: AnnouncementInput) => Promise<unknown>
}

export function PlatformAnnouncementForm({ existing, reuse, author, onClose, onSave }: Props) {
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
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState<AnnouncementInput | null>(null)
  const [startPassed, setStartPassed] = useState(false)
  const headlineRef = useRef<HTMLInputElement>(null)
  const detailsRef = useRef<HTMLTextAreaElement>(null)
  const linkRef = useRef<HTMLInputElement>(null)
  const startRef = useRef<HTMLButtonElement>(null)
  const endRef = useRef<HTMLButtonElement>(null)

  const startValue = joinDayTime(start.day, start.time)
  const endValue = joinDayTime(end.day, end.time)
  const endIso = endValue?.toISOString() ?? ''
  const scheduled = Boolean(startValue && startValue.getTime() > openedAt)
  const heading = editing ? t('admin.announcementForm.editTitle') : t('admin.announcementForm.writeTitle')
  const headlineLength = length(headline)
  const detailsLength = length(details)
  const footNote = startValue
    ? t(level === 'important' ? 'admin.announcementForm.footConfirm' : 'admin.announcementForm.footSees', { date: formatShortDateTime(startValue.toISOString()) })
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

  function buildValue(): AnnouncementInput | null {
    const next: Partial<Record<FieldKey, string>> = {}
    if (!headlineLength) next.headline = t('admin.announcementForm.errorHeadlineRequired')
    else if (headlineLength > headlineMax) next.headline = t('admin.announcementForm.errorHeadlineLong')
    if (detailsLength > detailsMax) next.details = t('admin.announcementForm.errorDetailsLong')
    if (link.trim() && !announcementLink(link.trim())) next.link = t('admin.announcementForm.errorLink')
    if (!startValue) next.start = t('admin.announcementForm.errorStartRequired')
    if (!endValue) next.end = t('admin.announcementForm.errorEndRequired')
    if (startValue && endValue) {
      if (endValue.getTime() <= startValue.getTime()) next.end = t('admin.announcementForm.errorEndAfterStart')
      else if (endValue.getTime() <= Date.now()) next.end = t('admin.announcementForm.errorEndFuture')
      else if (level === 'important' && endValue.getTime() - startValue.getTime() > importantMax) next.end = t('admin.announcementForm.errorImportantMax')
    }
    if (Object.keys(next).length) {
      setErrors(next)
      setFormError('')
      focusFirst(next)
      return null
    }
    const startsAt = startValue
      ? editing && existing && sameLocalMinute(start.day, start.time, existing.startsAt) ? existing.startsAt : startValue.toISOString()
      : null
    const endsAt = endValue
      ? editing && existing && sameLocalMinute(end.day, end.time, existing.endsAt) ? existing.endsAt : endValue.toISOString()
      : null
    if (!endsAt) return null
    setErrors({})
    setFormError('')
    return {
      headline: headline.trim(), details: details.trim(), level, linkUrl: link.trim() || null,
      startsAt, endsAt,
      ...(editing ? { requireReconfirm: reconfirm } : {}),
    }
  }

  async function save(value: AnnouncementInput) {
    setSaving(true)
    setFormError('')
    try {
      await onSave(value)
      setPending(null)
      setStartPassed(false)
      onClose()
    } catch (failure) {
      setPending(null)
      setStartPassed(false)
      setFormError(failure instanceof Error ? failure.message : t('admin.announcementForm.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  function closePending() {
    setPending(null)
    setStartPassed(false)
  }

  function windowProblem(value: AnnouncementInput, now: number): string | null {
    const startMs = value.startsAt ? Date.parse(value.startsAt) : now
    const endMs = Date.parse(value.endsAt)
    if (!Number.isFinite(endMs) || endMs <= now) return t('admin.announcementForm.errorEndFuture')
    if (endMs <= startMs) return t('admin.announcementForm.errorEndAfterStart')
    if (value.level === 'important' && endMs - startMs > importantMax) return t('admin.announcementForm.errorImportantMax')
    return null
  }

  /** The confirmation can stay open while time passes: re-check the window against the current clock. */
  function confirmPending() {
    if (!pending || saving) return
    const now = Date.now()
    const problem = windowProblem(pending, now)
    if (problem) {
      closePending()
      setFormError('')
      setErrors({ end: problem })
      window.requestAnimationFrame(() => endRef.current?.focus())
      return
    }
    const startMs = pending.startsAt ? Date.parse(pending.startsAt) : now
    if (scheduled && startMs <= now && !startPassed) {
      setStartPassed(true)
      return
    }
    void save(pending)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const value = buildValue()
    if (!value) return
    if (editing) void save(value)
    else {
      setStartPassed(false)
      setPending(value)
    }
  }

  return <>
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="announcement-dialog announcement-writer" showCloseButton={false}>
        <div className="announcement-form-head">
          <div><DialogTitle className="announcement-form-title">{heading}</DialogTitle></div>
          <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" className="announcement-close" />} aria-label={t('admin.announcementForm.close')}>
            <X aria-hidden="true" />
          </DialogClose>
        </div>
        <DialogDescription className="sr-only">{t('admin.announcementForm.dialogDescription')}</DialogDescription>
        <form className="announcement-form" onSubmit={submit} noValidate>
          <div className="announcement-form-body">
            <div className="announcement-form-grid">
              <div className="announcement-fields">
                {!editing && <fieldset className="announcement-levels">
                  <legend>{t('admin.announcementForm.importanceLegend')}</legend>
                  <label className={level === 'normal' ? 'is-on' : undefined}>
                    <input type="radio" name={`${id}-level`} checked={level === 'normal'} onChange={() => setLevel('normal')} />
                    <span><b>{t('admin.announcementForm.levelNormal')}</b><small>{t('admin.announcementForm.levelNormalHelp')}</small></span>
                    <ChoiceDrawing window={false} />
                  </label>
                  <label className={level === 'important' ? 'is-on' : undefined}>
                    <input type="radio" name={`${id}-level`} checked={level === 'important'} onChange={() => setLevel('important')} />
                    <span><b><Megaphone aria-hidden="true" />{t('admin.announcementForm.important')}</b><small>{t('admin.announcementForm.levelImportantHelp')}</small></span>
                    <ChoiceDrawing window />
                  </label>
                </fieldset>}

                <div className="announcement-field">
                  <label htmlFor={`${id}-headline`}>{t('admin.announcementForm.headline')}</label>
                  <Input
                    ref={headlineRef}
                    id={`${id}-headline`}
                    className="announcement-input"
                    value={headline}
                    placeholder={t('admin.announcementForm.headlinePlaceholder')}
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
                  <label htmlFor={`${id}-details`}>{t('admin.announcementForm.details')} <i>{t('admin.announcementForm.optional')}</i></label>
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
                      : <p className="announcement-help">{t('admin.announcementForm.plainText')}</p>}
                    <span className="announcement-count">{detailsLength} / 1,000</span>
                  </div>
                </div>

                <div className="announcement-field">
                  <label htmlFor={`${id}-link`}>{t('admin.announcementForm.link')} <i>{t('admin.announcementForm.optional')}</i></label>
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
                    <span className="announcement-label">{t('admin.announcementForm.starts')}</span>
                    <DateTimePicker
                      id={`${id}-start`}
                      required
                      label={t('admin.announcementForm.starts')}
                      value={start}
                      onChange={(value) => { setStart(value); clearError('start', 'end') }}
                      invalid={Boolean(errors.start)}
                      describedBy={errors.start ? `${id}-start-error` : undefined}
                      triggerRef={startRef}
                    />
                    {errors.start && <FieldError id={`${id}-start-error`} message={errors.start} />}
                  </div>
                  <div className="announcement-field announcement-when">
                    <span className="announcement-label">{t('admin.announcementForm.ends')}</span>
                    <DateTimePicker
                      id={`${id}-end`}
                      required
                      label={t('admin.announcementForm.ends')}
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
                  <span><strong>{t('admin.announcementForm.askAgain')}</strong><small>{t('admin.announcementForm.askAgainHelp')}</small></span>
                </label>}
              </div>
              <PlatformAnnouncementPreview
                level={level}
                headline={headline}
                details={details}
                linkUrl={link}
                endsAt={endIso}
                author={author}
              />
            </div>
            {formError && <p className="announcement-error" role="alert">{formError}</p>}
          </div>
          <div className="announcement-form-foot">
            <p className="announcement-foot-note">{footNote}</p>
            <Button type="button" variant="outline" className="announcement-foot-button" onClick={onClose} disabled={saving}>{t('admin.announcementForm.cancel')}</Button>
            <Button type="submit" className="announcement-foot-button" aria-disabled={saving}>{editing ? t('admin.announcementForm.saveChanges') : t('admin.announcementForm.continue')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>

    {pending && <Dialog open onOpenChange={(open) => { if (!open && !saving) closePending() }}>
      <DialogContent className="announcement-dialog announcement-people-dialog announcement-platform-ask" layer="nested" showCloseButton={false}>
        <DialogTitle className="announcement-form-title">{t('admin.announcementForm.confirmTitle')}</DialogTitle>
        {startPassed
          ? <DialogDescription className="announcement-platform-ask-text">
            {t('admin.announcementForm.startPassed', { headline: pending.headline })}
          </DialogDescription>
          : <DialogDescription className="announcement-platform-ask-text">
            {t('admin.announcementForm.confirmBody', {
              who: t(pending.level === 'important' ? 'admin.announcementForm.confirmImportant' : 'admin.announcementForm.confirmSees'),
              headline: pending.headline,
              date: formatShortDateTime(pending.startsAt ?? pending.endsAt),
            })}
          </DialogDescription>}
        <p className="announcement-platform-ask-note">{t('admin.announcementForm.reachesAll')}</p>
        {formError && <p className="announcement-error" role="alert">{formError}</p>}
        <div className="announcement-platform-actions">
          <Button type="button" variant="outline" disabled={saving} onClick={closePending}>{t('admin.announcementForm.back')}</Button>
          <Button type="button" aria-disabled={saving} onClick={confirmPending}>{startPassed ? t('admin.announcementForm.publish') : scheduled ? t('admin.announcementForm.schedule') : t('admin.announcementForm.publish')}</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </>
}
