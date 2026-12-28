import { useCopyText } from '@/libs/hooks/use-copy-text'
import { CopySelectionDialog } from '@/components/ui/copy-selection'
import { ArrowRight } from 'lucide-react'
import { toast } from 'sonner'
import { formatExact } from '@/libs/audit-log/dates'
import { aboutLink, actorRole, detailRows, doneBy, effectNote, leftOutNote, outcomeSentence } from '@/libs/audit-log/describe'
import type { AuditEntry } from '@/libs/audit-log/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { EntryLink } from './entry-link'
import './audit-log.css'

export function EntryDetails({ id, entry, onSearch }: { id: string; entry: AuditEntry; onSearch: (q: string) => void }) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const role = actorRole(entry)
  const time = formatExact(entry.occurred_at)
  const effect = effectNote(entry)
  const note = leftOutNote(entry)
  const about = aboutLink(entry)

  const link = `${window.location.origin}${withWorkspaceId(`/audit-log?entry=${encodeURIComponent(entry.id)}`, workspaceId)}`
  const linkCopy = useCopyText({ onCopyChange: (copied) => { if (copied) toast.success('Link copied') } })

  return <div id={id} className="audit-details">
    <dl>
      {detailRows(entry).map((row) => <div key={row.label}>
        <dt>{row.label}</dt>
        <dd>{'value' in row ? row.value : <>
          <span className="sr-only">Changed from </span>{row.before}
          <ArrowRight aria-hidden="true" className="audit-arrow" />
          <span className="sr-only"> to </span><strong>{row.after}</strong>
        </>}</dd>
      </div>)}
      <div><dt>Outcome</dt><dd>{outcomeSentence(entry)}</dd></div>
      <div><dt>Done by</dt><dd>{doneBy(entry)}{role && <span className="audit-muted"> · {role} at the time</span>}
        {entry.actor.kind === 'user' && entry.actor.id && <span className="audit-aside">Person ID {entry.actor.id}</span>}</dd></div>
      <div><dt>Exact time</dt><dd><time dateTime={entry.occurred_at}>{time.local}</time> <span className="audit-muted">{time.zone} ({time.utc})</span></dd></div>
      <div><dt>Entry number</dt><dd>{entry.id}<span className="audit-aside">Numbers are shared by all workspaces, so gaps are normal.</span></dd></div>
    </dl>
    {effect && <p className="audit-note">{effect}</p>}
    {note && <p className="audit-note">{note}</p>}
    <div className="audit-links">
      <EntryLink entry={entry} />
      {about && <button type="button" className="audit-link" onClick={() => onSearch(about.q)}>{about.label}</button>}
      <button type="button" className="audit-link" onClick={() => void linkCopy.copy(link)}>{linkCopy.selectMode ? 'Select text' : 'Copy link to this entry'}</button>
      {linkCopy.dialogValue !== null && <CopySelectionDialog value={linkCopy.dialogValue} label="link" title="Link to this entry" onClose={linkCopy.closeDialog} />}
    </div>
  </div>
}
