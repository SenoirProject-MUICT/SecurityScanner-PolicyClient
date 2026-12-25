import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowUpDown, Plus, Search, Tag, X } from 'lucide-react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { StateView } from '@/components/state-view/state-view'
import { useSlashFocus } from '@/components/use-slash-focus'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { useLabels } from '@/libs/labels/hooks'
import type { Policy } from '@/libs/policies'
import { usePolicies } from '@/libs/policies/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { canWriteLabels } from '@/libs/workspaces/permissions'
import { DeleteLabelDialog } from './delete-label-dialog'
import { LabelDetail } from './label-detail'
import { LabelForm } from './label-form'
import { LabelList, LabelListSkeleton } from './label-list'
import { labelKey, type LabelEntry } from './types'
import '@/components/policies.css'
import './labels.css'

const SORTS = { name: 'Name A–Z', used: 'Most used', newest: 'Newest' } as const
type Sort = keyof typeof SORTS

const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase()
const duplicateMessage = 'A label with this name already exists.'

function sortEntries(entries: LabelEntry[], sort: Sort) {
  // Entries arrive sorted by name, and sorting is stable, so ties stay by name.
  if (sort === 'used') return entries.toSorted((a, b) => b.policies.length - a.policies.length)
  if (sort === 'newest') return entries.toSorted((a, b) => (b.record?.createdAt ?? '').localeCompare(a.record?.createdAt ?? ''))
  return entries
}

/** The element to focus once it is on screen. */
type FocusTarget = { attribute: 'data-label-heading' | 'data-label-edit' | 'data-label-new' | 'data-label-row'; value: string }

const findTarget = ({ attribute, value }: FocusTarget) => [...document.querySelectorAll<HTMLElement>(`[${attribute}]`)].find((element) => element.getAttribute(attribute) === value)

export function LabelsPage() {
  const { labels, labelRecords, isLoading, error, refetch, create, update, remove } = useLabels()
  const { policies, isLoading: policiesLoading, error: policiesError, refetch: refetchPolicies } = usePolicies()
  const { role } = useWorkspaceRole()
  const navigate = useWorkspaceNavigate()
  const canManage = canWriteLabels(role)
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'all' | 'unused'>('all')
  const [sort, setSort] = useState<Sort>('name')
  const [editor, setEditor] = useState<{ mode: 'create' } | { mode: 'edit'; name: string } | null>(null)
  const [removal, setRemoval] = useState<{ name: string; from: 'row' | 'pane'; open: boolean } | null>(null)
  const [isRemoving, setRemoving] = useState(false)
  const focusTarget = useRef<FocusTarget | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useSlashFocus(searchRef)
  // A save can finish after the user has left, and must not rewrite the next page's address.
  const onPage = useRef(true)
  useEffect(() => {
    onPage.current = true
    return () => { onPage.current = false }
  }, [])

  const countsKnown = !policiesLoading && !policiesError
  const policiesByLabel = new Map<string, Policy[]>()
  for (const policy of policies) {
    for (const label of policy.labels) {
      const list = policiesByLabel.get(label)
      if (list) list.push(policy)
      else policiesByLabel.set(label, [policy])
    }
  }
  const recordByName = new Map(labelRecords.map((record) => [record.name, record]))
  const entries: LabelEntry[] = labels.map((name) => ({ name, record: recordByName.get(name), policies: policiesByLabel.get(name) ?? [] }))

  // Reviewers have no tabs, and "Unused" means nothing until the policies are known.
  const unused = canManage && countsKnown ? entries.filter((entry) => entry.policies.length === 0) : []
  const unusedOnly = canManage && countsKnown && tab === 'unused'
  const search = query.trim().toLocaleLowerCase()
  const matches = (entry: LabelEntry) => [entry.name, entry.record?.description ?? ''].some((text) => text.toLocaleLowerCase().includes(search))
  const visible = sortEntries((unusedOnly ? unused : entries).filter(matches), sort)

  // The address names the open label by id, or by name while it has no record.
  const openParam = params.get('label')
  const named = (list: LabelEntry[]) => list.find((entry) => entry.record?.id === openParam) ?? list.find((entry) => entry.name === openParam)
  // A label being edited stays open even if the search or the tab no longer lists it.
  const selected = editor?.mode === 'edit' ? named(entries) ?? visible[0] : named(visible) ?? visible[0]
  const creating = canManage && editor?.mode === 'create'
  // A label that goes away while it is being edited takes its form with it, so saving cannot bring it back.
  const editing = canManage && editor?.mode === 'edit' && labels.includes(editor.name)
  const isEmpty = !isLoading && !error && labels.length === 0

  useEffect(() => {
    if (!focusTarget.current) return
    const target = findTarget(focusTarget.current)
    if (!target) return
    focusTarget.current = null
    target.focus()
  })

  function setOpenParam(key: string) {
    if (!onPage.current) return
    // Settings may have opened over the page during a save, so build from the address as it is now.
    const next = new URLSearchParams(window.location.search)
    next.set('label', key)
    setParams(next, { replace: true, state: window.history.state?.usr })
  }

  function select(entry: LabelEntry, reveal = false) {
    setEditor(null)
    setOpenParam(labelKey(entry))
    // On a narrow page the open label sits under the list.
    if (reveal) requestAnimationFrame(() => document.querySelector('.labels-pane')?.scrollIntoView({ block: 'nearest' }))
  }

  function startEdit(entry: LabelEntry) {
    if (!canManage) return
    setOpenParam(labelKey(entry))
    setEditor({ mode: 'edit', name: entry.name })
  }

  function cancelEditor() {
    if (editor?.mode !== 'edit') focusTarget.current = { attribute: 'data-label-new', value: '' }
    // The search may have hidden the edited label, and its Edit button with it.
    else if (visible.some((entry) => entry.name === editor.name)) focusTarget.current = { attribute: 'data-label-edit', value: editor.name }
    else searchRef.current?.focus()
    setEditor(null)
  }

  function askDelete(entry: LabelEntry, from: 'row' | 'pane') {
    if (canManage) setRemoval({ name: entry.name, from, open: true })
  }

  const showPolicies = (name: string) => navigate(`/policies?label=${encodeURIComponent(name)}`)

  async function submitCreate(name: string) {
    // A name that only exists on policies may still be added to the library.
    if (labelRecords.some((label) => sameName(label.name, name))) throw new Error(duplicateMessage)
    const record = await create(name)
    focusTarget.current = { attribute: 'data-label-heading', value: record.name }
    setOpenParam(record.id)
    setEditor(null)
    setQuery('')
    setTab('all')
    toast.success(`“${record.name}” created.`)
  }

  async function submitRename(oldName: string, name: string) {
    if (name === oldName) return cancelEditor()
    // Renaming onto another label would silently merge the two on every policy.
    if (labels.some((other) => other !== oldName && sameName(other, name))) throw new Error(duplicateMessage)
    const record = recordByName.get(oldName) ?? await create(oldName)
    // Follow the label by id from here on: its name is about to change.
    setOpenParam(record.id)
    await update(record.id, name)
    focusTarget.current = { attribute: 'data-label-edit', value: name }
    setEditor(null)
    setQuery('')
    toast.success('Label saved.')
  }

  async function confirmDelete() {
    if (!removal) return
    const { name } = removal
    const index = visible.findIndex((entry) => entry.name === name)
    const next = visible[index + 1] ?? visible[index - 1]
    setRemoving(true)
    try {
      const record = recordByName.get(name) ?? await create(name)
      await remove(record.id)
      // Deleting another label from its row leaves the open one as it is.
      const wasOpen = name === selected?.name
      focusTarget.current = next ? { attribute: wasOpen ? 'data-label-heading' : 'data-label-row', value: next.name } : { attribute: 'data-label-new', value: '' }
      if (wasOpen && next) setOpenParam(labelKey(next))
      setRemoval({ ...removal, open: false })
      toast.success(`“${name}” deleted.`)
    } catch (cause) {
      toast.error('The label wasn’t deleted.', { description: cause instanceof Error ? cause.message : 'Please try again.' })
    } finally {
      setRemoving(false)
    }
  }

  function dialogFocus() {
    // After a delete the next label's heading takes focus, once it is on screen.
    if (!removal || focusTarget.current) return false
    const selector = removal.from === 'row' ? 'data-label-row' : 'data-label-more'
    return [...document.querySelectorAll<HTMLElement>(`[${selector}]`)].find((element) => element.getAttribute(selector) === removal.name) ?? false
  }

  const newLabelButton = <Button className="primary-action library-new" data-label-new="" onClick={() => setEditor({ mode: 'create' })}><Plus aria-hidden="true" />New label</Button>

  const form = creating
    ? <LabelForm key="create" title="New label" hint="2 to 32 characters." submitLabel="Create label" pendingLabel="Creating…" onSubmit={submitCreate} onCancel={cancelEditor} />
    : editing && editor?.mode === 'edit'
      ? <LabelForm key="edit" title="Edit label" initialName={editor.name} hint={renameHint(countsKnown ? policiesByLabel.get(editor.name)?.length ?? 0 : 0)} submitLabel="Save changes" pendingLabel="Saving…" onSubmit={(name) => submitRename(editor.name, name)} onCancel={cancelEditor} />
      : null

  function body() {
    if (isLoading) return <LabelListSkeleton />
    if (error && !labels.length) return <Empty className="labels-empty-state" role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertCircle /></EmptyMedia>
        <EmptyTitle>Could not load labels</EmptyTitle>
        <EmptyDescription>{error}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyContent>
    </Empty>
    if (isEmpty) return form ?? <Empty className="labels-empty-state">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Tag /></EmptyMedia>
        <EmptyTitle>No labels yet</EmptyTitle>
        <EmptyDescription>{canManage
          ? 'Labels group related policies. Create one here, then choose it when you create or edit a policy.'
          : 'Labels group related policies. A security admin or the workspace owner creates them here.'}</EmptyDescription>
      </EmptyHeader>
      {canManage && <EmptyContent>{newLabelButton}</EmptyContent>}
    </Empty>

    return <>
      <div className="library-toolbar">
        {canManage && <nav className="library-lens-tabs" aria-label="Views">
          <button type="button" className={`library-lens-tab${unusedOnly ? '' : ' is-active'}`} aria-pressed={!unusedOnly} onClick={() => { setEditor(null); setTab('all') }}>All labels</button>
          <button type="button" className={`library-lens-tab${unusedOnly ? ' is-active' : ''}`} aria-pressed={unusedOnly} aria-label={unused.length ? `Unused ${unused.length}` : 'Unused'} disabled={!countsKnown} onClick={() => { setEditor(null); setTab('unused') }}>
            Unused{unused.length > 0 && <span className="library-lens-count">{unused.length}</span>}
          </button>
        </nav>}
        <div className="library-toolbar-controls">
          <label className="library-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Search labels</span>
            <Input ref={searchRef} value={query} placeholder="Search labels" autoComplete="off" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setQuery('') }} />
            {query
              ? <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X aria-hidden="true" /></button>
              : <kbd aria-hidden="true">/</kbd>}
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="sm" className="library-sort-button" aria-label={`Sort: ${SORTS[sort]}`} />}>
              <ArrowUpDown aria-hidden="true" /><span>{SORTS[sort]}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuRadioGroup value={sort} onValueChange={(value) => {
                // Keep the label that is open, wherever it moves to.
                if (selected) setOpenParam(labelKey(selected))
                setSort(value as Sort)
              }}>
                {Object.entries(SORTS).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value} closeOnClick>{label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {!visible.length && !form
        ? search
          ? <StateView kind="no-results" size="section" title={`No labels match “${query.trim()}”`} description="Try a shorter word, or check the spelling." action={{ label: 'Clear search', onClick: () => setQuery('') }} />
          : <StateView kind="done" size="section" title="Every label is in use" description="There’s nothing to clean up." action={{ label: 'Show all labels', onClick: () => setTab('all') }} />
        : <div className="labels-split">
          <LabelList entries={visible} openKey={!creating && selected ? labelKey(selected) : undefined} countsKnown={countsKnown} canManage={canManage}
            onSelect={select} onEdit={startEdit} onDelete={(entry) => askDelete(entry, 'row')} onShowPolicies={(entry) => showPolicies(entry.name)} />
          {form ?? (selected && <LabelDetail key={labelKey(selected)} entry={selected} colorOf={(name) => recordByName.get(name)?.color} canManage={canManage}
            policiesLoading={policiesLoading} policiesError={policiesError} onRetryPolicies={() => void refetchPolicies()}
            onEdit={() => startEdit(selected)} onDelete={() => askDelete(selected, 'pane')} onShowPolicies={() => showPolicies(selected.name)} />)}
        </div>}
    </>
  }

  return <MainPage className="policy-library labels-page">
    <MainPageHeader
      title="Labels"
      count={isLoading || error ? '—' : labels.length}
      actions={canManage && !isLoading && !(error && !labels.length) && !isEmpty && newLabelButton}
    />

    {!isLoading && error && labels.length > 0 && <div className="page-alert" role="alert"><span>Could not refresh labels: {error}</span><Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></div>}

    {body()}

    <DeleteLabelDialog
      open={canManage && Boolean(removal?.open)}
      name={removal?.name ?? ''}
      count={removal ? policiesByLabel.get(removal.name)?.length ?? 0 : 0}
      isDeleting={isRemoving}
      onClose={() => setRemoval((current) => current && { ...current, open: false })}
      onDelete={() => void confirmDelete()}
      onShowPolicies={() => { if (removal) showPolicies(removal.name) }}
      finalFocus={dialogFocus}
    />
  </MainPage>
}

function renameHint(count: number) {
  if (!count) return '2 to 32 characters.'
  return count === 1 ? 'A new name shows on its 1 policy. Approved policies stay approved.' : `A new name shows on all ${count} policies. Approved policies stay approved.`
}
