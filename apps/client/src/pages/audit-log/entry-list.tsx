import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, CircleHelp, CircleX } from 'lucide-react'
import { dayHeading, formatClock, localDayKey } from '@/libs/audit-log/dates'
import { categoryLabel, describeEntry, outcomeBadge } from '@/libs/audit-log/describe'
import type { AuditEntry } from '@/libs/audit-log/types'
import { ActorMark } from './actor-mark'
import { EntryDetails } from './entry-details'
import './audit-log.css'

type Props = { entries: AuditEntry[]; onSearch: (q: string) => void; defaultOpen?: boolean }

/** Newest first, grouped by the day it was for the reader. */
export function EntryList({ entries, onSearch, defaultOpen }: Props) {
  const { t } = useTranslation('settings')
  const headingId = useId()
  const now = new Date()
  const days = new Map<string, AuditEntry[]>()
  for (const entry of entries) {
    const date = new Date(entry.occurred_at)
    const key = Number.isNaN(date.getTime()) ? '' : localDayKey(date)
    const found = days.get(key)
    if (found) found.push(entry)
    else days.set(key, [entry])
  }

  return <div className="audit-days">
    {[...days].map(([key, items]) => {
      const { title, date } = dayHeading(key, now)
      return <section key={key} className="audit-day" aria-labelledby={`${headingId}-${key}`}>
        <h2 id={`${headingId}-${key}`}><span>{title || t('auditLog.entryList.unknownDay')}</span> <span className="audit-day-date">{date}</span></h2>
        <ol>{items.map((entry) => <EntryRow key={entry.id} entry={entry} onSearch={onSearch} defaultOpen={defaultOpen} />)}</ol>
      </section>
    })}
  </div>
}

function EntryRow({ entry, onSearch, defaultOpen = false }: { entry: AuditEntry; onSearch: (q: string) => void; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const detailsId = useId()
  const outcome = outcomeBadge(entry)
  const OutcomeIcon = entry.outcome === 'failed' ? CircleX : CircleHelp

  return <li className="audit-entry">
    <button type="button" className="audit-row" aria-expanded={open} aria-controls={open ? detailsId : undefined} onClick={() => setOpen((value) => !value)}>
      <time className="audit-time" dateTime={entry.occurred_at}>{formatClock(entry.occurred_at)}</time>
      <ActorMark entry={entry} />
      <span className="audit-sentence">
        {describeEntry(entry).map((part, index) => part.strong ? <strong key={index}>{part.text}</strong> : <span key={index}>{part.text}</span>)}
        {outcome && <>{' '}<span className={`audit-outcome is-${entry.outcome}`}><OutcomeIcon aria-hidden="true" />{outcome}</span></>}
      </span>
      <span className="audit-kind">{categoryLabel(entry.category)}</span>
      <ChevronDown aria-hidden="true" className="audit-chevron" />
    </button>
    {open && <EntryDetails id={detailsId} entry={entry} onSearch={onSearch} />}
  </li>
}
