import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { useSearchParams } from 'react-router'
import { LogbookIllustration } from '@/components/illustrations/logbook-illustration'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/libs/api/client'
import { zoneName } from '@/libs/audit-log/dates'
import { activeFilters, isEntryId, noFilters, readFilters, withoutFilter, writeFilters, type AuditFilters } from '@/libs/audit-log/filters'
import { useAuditEntries, useAuditEntry, useAuditPeople } from '@/libs/audit-log/hooks'
import type { AuditEntry } from '@/libs/audit-log/types'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { canReadAuditLog } from '@/libs/workspaces/permissions'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { DownloadBox } from './download-box'
import { EntryList } from './entry-list'
import { EntrySkeleton } from './entry-skeleton'
import { AuditFiltersSheet } from './filters-sheet'
import './audit-log.css'

/** An entry that only says the log began, so nothing has changed since. */
const FIRST_ENTRIES = new Set(['workspace.audit_started', 'workspace.created'])
const SEARCH_PAUSE_MS = 250

const status = (error: unknown) => error instanceof ApiError ? error.status : 0

export function AuditLogPage() {
  const navigate = useWorkspaceNavigate()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role, isLoading: roleLoading } = useWorkspaceRole()
  const [params, setParams] = useSearchParams()
  const filters = readFilters(params)
  const entryId = params.get('entry') ?? ''
  const [filtersOpen, setFiltersOpen] = useState(false)
  const allowed = canReadAuditLog(role)

  // The role is known before anything is asked for, so a reviewer's browser never receives an entry.
  const scope = { workspaceId, userId: user?.id ?? '', enabled: !roleLoading && allowed && Boolean(workspaceId) }
  const list = useAuditEntries({ ...scope, enabled: scope.enabled && !entryId }, filters)
  const single = useAuditEntry(scope, entryId)
  const people = useAuditPeople({ ...scope, enabled: scope.enabled && (filtersOpen || Boolean(filters.actorId)) })

  const update = (next: AuditFilters, replace = false) => setParams(writeFilters(next), { replace })
  const search = useSearchDraft(filters.q, (q) => update({ ...filters, q }, true))

  if (!roleLoading && (!allowed || status(list.error) === 403 || status(single.error) === 403)) {
    return <MainPage className="audit-page">
      <StateView kind="no-access" headingLevel={1} title="You can’t open the audit log"
        description="Only the workspace owner and security admins can read it. Ask one of them if you need to know about a change."
        action={{ label: 'Back to Overview', onClick: () => navigate('/') }} />
    </MainPage>
  }

  const personName = people.data?.find((person) => person.id === filters.actorId)?.name ?? 'One person'
  const entries = list.data?.pages.flatMap((page) => page.items) ?? []
  const shown = entryId ? (single.data ? [single.data] : []) : entries
  const chips = entryId
    ? [{ key: 'entry', label: `Entry ${(single.data?.id ?? entryId).slice(0, 20)}`, next: noFilters }]
    : activeFilters(filters, personName, new Date()).map((item) => ({ ...item, next: withoutFilter(filters, item.key) }))
  const filtered = chips.length > 0 || filters.q.trim().length >= 2
  const loaded = entryId ? Boolean(single.data) : Boolean(list.data) && !list.isPlaceholderData
  const clearAll = () => { search.reset(''); update(noFilters) }
  const searchFor = (q: string) => { search.reset(q); update({ ...noFilters, q }) }

  let count: string | null = null
  if (loaded) {
    const many = `${shown.length} ${shown.length === 1 ? 'entry' : 'entries'}`
    count = !entryId && list.hasNextPage ? `Showing the latest ${many}` : many
  }

  return <MainPage className="audit-page">
    <MainPageHeader title="Audit log"
      description="Who changed what in this workspace, and when. Entries can’t be changed or deleted in Zentra."
      actions={<>
        <AuditFiltersSheet open={filtersOpen} onOpenChange={setFiltersOpen} active={chips.length}
          filters={filters} people={people.data ?? []} peopleFailed={people.isError}
          onApply={(next) => update(next)} />
        <DownloadBox workspaceId={workspaceId} userId={scope.userId} filters={entryId ? noFilters : filters} personName={personName}
          disabled={!loaded || shown.length === 0} onChangeFilters={() => setFiltersOpen(true)} />
      </>} />

    <div className="audit-toolbar">
      <label className="audit-search">
        <Search aria-hidden="true" />
        <input type="search" aria-label="Search what was changed" placeholder="Search what was changed" autoComplete="off" maxLength={100}
          value={search.value} onChange={(event) => search.change(event.target.value)} />
      </label>
      <p className="audit-count" role="status" data-testid="audit-count">{count}</p>
      {chips.map((item) => <button key={item.key} type="button" className="audit-chip" aria-label={`Remove filter: ${item.label}`} onClick={() => update(item.next)}>
        {item.label}<X aria-hidden="true" />
      </button>)}
      {chips.length > 0 && <button type="button" className="audit-clear" onClick={clearAll}>Clear all</button>}
      {shown.length > 0 && <p className="audit-zone">Times in your time zone, {zoneName(new Date(shown[0].occurred_at))}</p>}
    </div>

    {entryId ? <SingleEntry query={single} valid={isEntryId(entryId)} onSearch={searchFor} onWholeLog={clearAll} /> : wholeLog()}
  </MainPage>

  // Plain render functions, not components: a component declared here would remount the rows on every render.
  function wholeLogBody(): ReactNode {
    if (!list.data) {
      return list.isError
        ? <StateView kind="error" title="Couldn’t load the audit log" description="The log itself is not affected. Check your connection, then try again."
          action={{ label: 'Try again', onClick: () => void list.refetch(), busy: list.isFetching }} />
        : <EntrySkeleton />
    }
    if (entries.length === 0 && filtered) {
      return <StateView kind="no-results" title="No entries match"
        description={filters.q.trim().length >= 2 ? 'Search looks only at the names of what was changed. Try another name, or remove a filter.' : 'Try a longer time range, or remove a filter.'}
        action={{ label: 'Clear filters', onClick: clearAll }} />
    }
    const nothingSince = !filtered && !list.hasNextPage && (entries.length === 0 || (entries.length === 1 && FIRST_ENTRIES.has(entries[0].action)))
    return <>
      {entries.length > 0 && <EntryList entries={entries} onSearch={searchFor} />}
      {nothingSince && <StateView kind="empty" illustration={<LogbookIllustration />} title="Nothing has changed yet"
        description="The next change in this workspace will be written here."
        action={{ label: 'Open policies', onClick: () => navigate('/policies') }} />}
      {list.isFetchNextPageError
        ? <StateNotice kind="error" className="audit-notice" message="Older entries couldn’t be loaded."
          action={{ label: 'Try again', onClick: () => void list.fetchNextPage() }} />
        : list.hasNextPage && <div className="audit-more">
          <Button type="button" variant="outline" className="audit-action" disabled={list.isFetchingNextPage} focusableWhenDisabled onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? 'Loading older entries…' : 'Show older entries'}
          </Button>
        </div>}
      {!list.hasNextPage && filtered && <p className="audit-end">No older entries match.</p>}
    </>
  }

  function wholeLog() {
    return <div aria-busy={list.isPlaceholderData || undefined}>
      {list.isRefetchError && <StateNotice kind="error" className="audit-notice" message="New entries couldn’t be loaded. The list below may be out of date."
        action={{ label: 'Try again', onClick: () => void list.refetch() }} />}
      {wholeLogBody()}
    </div>
  }
}

type SingleProps = { query: ReturnType<typeof useAuditEntry>; valid: boolean; onSearch: (q: string) => void; onWholeLog: () => void }

/** A link to one entry shows only it, already open. */
function SingleEntry({ query, valid, onSearch, onWholeLog }: SingleProps) {
  const entry: AuditEntry | undefined = query.data
  if (!entry) {
    if (!valid || status(query.error) === 404 || status(query.error) === 422) {
      return <StateView kind="not-found" title="This entry isn’t in this log" description="It may belong to another workspace."
        action={{ label: 'Show the whole log', onClick: onWholeLog }} />
    }
    if (query.isError) {
      return <StateView kind="error" title="Couldn’t load the audit log" description="The log itself is not affected. Check your connection, then try again."
        action={{ label: 'Try again', onClick: () => void query.refetch(), busy: query.isFetching }} />
    }
    return <EntrySkeleton />
  }
  return <>
    <EntryList key={entry.id} entries={[entry]} onSearch={onSearch} defaultOpen />
    <div className="audit-more"><Button type="button" variant="outline" className="audit-action" onClick={onWholeLog}>Show the whole log</Button></div>
  </>
}

/** The search box: what is typed shows at once, and reaches the address after a short pause. */
function useSearchDraft(address: string, write: (q: string) => void) {
  const [value, setValue] = useState(address)
  const [seen, setSeen] = useState({ address, written: address })
  const timer = useRef(0)
  const latest = useRef(write)
  useEffect(() => { latest.current = write })
  useEffect(() => () => window.clearTimeout(timer.current), [])

  // The address changed from elsewhere (Back, a link): the box follows it.
  if (address !== seen.address) {
    setSeen({ address, written: address })
    if (address !== seen.written) setValue(address)
  }

  return {
    value,
    change(next: string) {
      setValue(next)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        setSeen((current) => ({ ...current, written: next }))
        latest.current(next)
      }, SEARCH_PAUSE_MS)
    },
    /** Another control set the search; anything still waiting to be written is dropped. */
    reset(next: string) {
      window.clearTimeout(timer.current)
      setValue(next)
      setSeen((current) => ({ ...current, written: next }))
    },
  }
}
