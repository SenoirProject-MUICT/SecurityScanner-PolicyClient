import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('settings')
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
      <StateView kind="no-access" headingLevel={1} title={t('auditLog.page.noAccessTitle')}
        description={t('auditLog.page.noAccessDescription')}
        action={{ label: t('auditLog.page.backOverview'), onClick: () => navigate('/') }} />
    </MainPage>
  }

  const personName = people.data?.find((person) => person.id === filters.actorId)?.name ?? t('auditLog.page.personFallback')
  const entries = list.data?.pages.flatMap((page) => page.items) ?? []
  const shown = entryId ? (single.data ? [single.data] : []) : entries
  const chips = entryId
    ? [{ key: 'entry', label: t('auditLog.page.entryChip', { id: (single.data?.id ?? entryId).slice(0, 20) }), next: noFilters }]
    : activeFilters(filters, personName, new Date()).map((item) => ({ ...item, next: withoutFilter(filters, item.key) }))
  const filtered = chips.length > 0 || filters.q.trim().length >= 2
  const loaded = entryId ? Boolean(single.data) : Boolean(list.data) && !list.isPlaceholderData
  const clearAll = () => { search.reset(''); update(noFilters) }
  const searchFor = (q: string) => { search.reset(q); update({ ...noFilters, q }) }

  let count: string | null = null
  if (loaded) {
    const many = t(shown.length === 1 ? 'auditLog.page.entryOne' : 'auditLog.page.entryMany', { count: shown.length })
    count = !entryId && list.hasNextPage ? t('auditLog.page.showingLatest', { entries: many }) : many
  }

  return <MainPage className="audit-page">
    <MainPageHeader title={t('auditLog.page.title')}
      description={t('auditLog.page.description')}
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
        <input type="search" aria-label={t('auditLog.page.searchLabel')} placeholder={t('auditLog.page.searchLabel')} autoComplete="off" maxLength={100}
          value={search.value} onChange={(event) => search.change(event.target.value)} />
      </label>
      <p className="audit-count" role="status" data-testid="audit-count">{count}</p>
      {chips.map((item) => <button key={item.key} type="button" className="audit-chip" aria-label={t('auditLog.page.removeFilter', { label: item.label })} onClick={() => update(item.next)}>
        {item.label}<X aria-hidden="true" />
      </button>)}
      {chips.length > 0 && <button type="button" className="audit-clear" onClick={clearAll}>{t('auditLog.page.clearAll')}</button>}
      {shown.length > 0 && <p className="audit-zone">{t('auditLog.page.timesInZone', { zone: zoneName(new Date(shown[0].occurred_at)) })}</p>}
    </div>

    {entryId ? <SingleEntry query={single} valid={isEntryId(entryId)} onSearch={searchFor} onWholeLog={clearAll} /> : wholeLog()}
  </MainPage>

  // Plain render functions, not components: a component declared here would remount the rows on every render.
  function wholeLogBody(): ReactNode {
    if (!list.data) {
      return list.isError
        ? <StateView kind="error" title={t('auditLog.page.loadErrorTitle')} description={t('auditLog.page.loadErrorDescription')}
          action={{ label: t('auditLog.page.tryAgain'), onClick: () => void list.refetch(), busy: list.isFetching }} />
        : null
    }
    if (entries.length === 0 && filtered) {
      return <StateView kind="no-results" title={t('auditLog.page.noMatchTitle')}
        description={filters.q.trim().length >= 2 ? t('auditLog.page.noMatchSearch') : t('auditLog.page.noMatchFilter')}
        action={{ label: t('auditLog.page.clearFilters'), onClick: clearAll }} />
    }
    const nothingSince = !filtered && !list.hasNextPage && (entries.length === 0 || (entries.length === 1 && FIRST_ENTRIES.has(entries[0].action)))
    return <>
      {entries.length > 0 && <EntryList entries={entries} onSearch={searchFor} />}
      {nothingSince && <StateView kind="empty" illustration={<LogbookIllustration />} title={t('auditLog.page.emptyTitle')}
        description={t('auditLog.page.emptyDescription')}
        action={{ label: t('auditLog.page.openPolicies'), onClick: () => navigate('/policies') }} />}
      {list.isFetchNextPageError
        ? <StateNotice kind="error" className="audit-notice" message={t('auditLog.page.olderFailed')}
          action={{ label: t('auditLog.page.tryAgain'), onClick: () => void list.fetchNextPage() }} />
        : list.hasNextPage && <div className="audit-more">
          <Button type="button" variant="outline" className="audit-action" disabled={list.isFetchingNextPage} focusableWhenDisabled onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? t('auditLog.page.loadingOlder') : t('auditLog.page.showOlder')}
          </Button>
        </div>}
      {!list.hasNextPage && filtered && <p className="audit-end">{t('auditLog.page.noOlder')}</p>}
    </>
  }

  function wholeLog() {
    return <div aria-busy={list.isPlaceholderData || undefined}>
      {list.isRefetchError && <StateNotice kind="error" className="audit-notice" message={t('auditLog.page.refreshFailed')}
        action={{ label: t('auditLog.page.tryAgain'), onClick: () => void list.refetch() }} />}
      <EntrySkeleton active={!list.data && !list.isError} fallback={wholeLogBody()} />
    </div>
  }
}

type SingleProps = { query: ReturnType<typeof useAuditEntry>; valid: boolean; onSearch: (q: string) => void; onWholeLog: () => void }

/** A link to one entry shows only it, already open. */
function SingleEntry({ query, valid, onSearch, onWholeLog }: SingleProps) {
  const { t } = useTranslation('settings')
  const entry: AuditEntry | undefined = query.data
  return <EntrySkeleton active={valid && !entry && !query.isError} fallback={body()} />

  function body() {
    if (!entry) {
      if (!valid || status(query.error) === 404 || status(query.error) === 422) {
        return <StateView kind="not-found" title={t('auditLog.page.notFoundTitle')} description={t('auditLog.page.notFoundDescription')}
          action={{ label: t('auditLog.page.showWholeLog'), onClick: onWholeLog }} />
      }
      if (query.isError) {
        return <StateView kind="error" title={t('auditLog.page.loadErrorTitle')} description={t('auditLog.page.loadErrorDescription')}
          action={{ label: t('auditLog.page.tryAgain'), onClick: () => void query.refetch(), busy: query.isFetching }} />
      }
      return null
    }
    return <>
      <EntryList key={entry.id} entries={[entry]} onSearch={onSearch} defaultOpen />
      <div className="audit-more"><Button type="button" variant="outline" className="audit-action" onClick={onWholeLog}>{t('auditLog.page.showWholeLog')}</Button></div>
    </>
  }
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
