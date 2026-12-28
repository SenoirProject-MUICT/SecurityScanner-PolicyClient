import { useId, useState, type FormEvent } from 'react'
import { Megaphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { announcementLink } from '@/libs/announcements/selection'
import type { Announcement, AnnouncementInput, AnnouncementLevel } from '@/libs/announcements/types'
import { AnnouncementContent } from './announcement-content'

const day = 86_400_000
const headlineMax = 90
const detailsMax = 1000
const length = (value: string) => Array.from(value.trim()).length

function localInput(value: string | number) {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

type Props = {
  existing?: Announcement
  reuse?: boolean
  scope: Announcement['scope']
  author: string
  onClose: () => void
  onSave: (value: AnnouncementInput) => Promise<unknown>
}

export function AnnouncementForm({ existing, reuse, scope, author, onClose, onSave }: Props) {
  const editing = Boolean(existing && !reuse)
  const id = useId()
  const [openedAt] = useState(Date.now)
  const [level, setLevel] = useState<AnnouncementLevel>(existing?.level ?? 'normal')
  const [headline, setHeadline] = useState(existing?.headline ?? '')
  const [details, setDetails] = useState(existing?.details ?? '')
  const [link, setLink] = useState(existing?.linkUrl ?? '')
  const [start, setStart] = useState(() => editing && existing ? localInput(existing.startsAt) : '')
  const [end, setEnd] = useState(() => localInput(editing && existing ? existing.endsAt : Date.now() + 7 * day))
  const [reconfirm, setReconfirm] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const previewEnd = end && Number.isFinite(Date.parse(end)) ? new Date(end).toISOString() : ''
  const scheduled = Boolean(start && Date.parse(start) > openedAt)
  const heading = editing ? 'Edit announcement' : 'Write an announcement'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const startsAt = editing && existing && localInput(existing.startsAt) === start ? existing.startsAt : start ? new Date(start).toISOString() : null
    const startTime = startsAt ? Date.parse(startsAt) : Date.now()
    if (!length(headline) || length(headline) > headlineMax) {
      setError('Enter a headline of 1 to 90 characters.')
      return
    }
    if (length(details) > detailsMax) {
      setError('Keep the details to 1,000 characters.')
      return
    }
    if (link.trim() && !announcementLink(link.trim())) {
      setError('Enter a valid link that starts with https://.')
      return
    }
    if (!previewEnd || Date.parse(previewEnd) <= Math.max(startTime, Date.now())) {
      setError('Choose an end time after the start time and in the future.')
      return
    }
    if (level === 'important' && Date.parse(previewEnd) - startTime > 14 * day) {
      setError('Important announcements can last up to 14 days.')
      return
    }
    setSaving(true)
    setError('')
    try {
      await onSave({
        headline: headline.trim(), details: details.trim(), level, linkUrl: link.trim() || null,
        startsAt, endsAt: editing && existing && localInput(existing.endsAt) === end ? existing.endsAt : previewEnd,
        ...(editing ? { requireReconfirm: reconfirm } : {}),
      })
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t save the announcement. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
    <DialogContent className="announcement-dialog sm:max-w-4xl">
      <DialogTitle className="announcement-title">{heading}</DialogTitle>
      <DialogDescription className="sr-only">Write and preview a message for everyone.</DialogDescription>
      <form onSubmit={(event) => void save(event)} noValidate>
        <div className="announcement-form-grid">
          <div className="announcement-fields">
            <fieldset>
              <legend>How important is it?</legend>
              <div className="announcement-choices">
                <label><input type="radio" name={`${id}-level`} checked={level === 'normal'} onChange={() => setLevel('normal')} />
                  <span><strong>Normal</strong><small>A note at the top. People close it.</small></span>
                </label>
                <label><input type="radio" name={`${id}-level`} checked={level === 'important'} onChange={() => setLevel('important')} />
                  <span><strong>Important</strong><small>A window everyone confirms. A solid line stays until the end.</small></span>
                </label>
              </div>
            </fieldset>
            <label htmlFor={`${id}-headline`}>Headline <small>{length(headline)} / 90</small></label>
            <Input id={`${id}-headline`} value={headline} onChange={(event) => setHeadline(event.target.value)} required />
            <label htmlFor={`${id}-details`}>Details (optional) <small>{length(details)} / 1,000</small></label>
            <Textarea id={`${id}-details`} value={details} onChange={(event) => setDetails(event.target.value)} rows={4} />
            <p className="announcement-quiet">Plain text</p>
            <label htmlFor={`${id}-link`}>Link (optional)</label>
            <Input id={`${id}-link`} value={link} onChange={(event) => setLink(event.target.value)} placeholder="https://" maxLength={2048} />
            <div className="announcement-dates">
              <div><label htmlFor={`${id}-start`}>Starts</label><Input type="datetime-local" id={`${id}-start`} value={start} onChange={(event) => setStart(event.target.value)} required={editing} /><small>{editing ? 'Your local time' : 'Now if left blank'}</small></div>
              <div><label htmlFor={`${id}-end`}>Ends</label><Input type="datetime-local" id={`${id}-end`} value={end} onChange={(event) => setEnd(event.target.value)} required /><small>Your local time</small></div>
            </div>
            {editing && level === 'important' && existing?.level === 'important' && <label className="announcement-checkbox"><input type="checkbox" checked={reconfirm} onChange={(event) => setReconfirm(event.target.checked)} />Ask everyone to confirm again</label>}
          </div>
          <section className="announcement-preview" aria-label="Preview">
            <h3>In Zentra</h3>
            {level === 'important' && <div className="announcement-line"><span className="announcement-level"><Megaphone aria-hidden="true" />Important</span><strong>{headline.trim() || 'Your headline'}</strong></div>}
            <div className="announcement-preview-content">
              <p><strong>{headline.trim() || 'Your headline'}</strong></p>
              <AnnouncementContent item={{ scope, createdByName: author, details, linkUrl: link.trim(), endsAt: previewEnd }} />
              <span className="announcement-preview-button">{level === 'important' ? 'I have read this' : 'Got it'}</span>
            </div>
          </section>
        </div>
        {error && <p className="announcement-error" role="alert">{error}</p>}
        <div className="announcement-form-actions">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" aria-disabled={saving}>{editing ? 'Save changes' : scheduled ? 'Schedule' : 'Publish'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
