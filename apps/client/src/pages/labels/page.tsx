import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowUpDown, Plus, Search, X } from 'lucide-react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { LabelsIllustration } from '@/components/illustrations/labels-illustration'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { useSlashFocus } from '@/components/use-slash-focus'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/libs/api/client'
import { compareText } from '@/libs/format'
import { useLabels } from '@/libs/labels/hooks'
import { ChoosePoliciesSheet } from './choose-policies-sheet'
import { labelColor } from '@/libs/labels/tone'
import type { LabelInput } from '@/libs/labels'
import { MAX_POLICY_LABELS } from '@/libs/labels/types'
import type { Policy } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { usePolicies } from '@/libs/policies/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { canWriteLabels } from '@/libs/workspaces/permissions'
import { DeleteLabelDialog } from './delete-label-dialog'
import { LabelDetail } from './label-detail'
import { LabelForm, type LabelValues } from './label-form'
import { LabelList, LabelListSkeleton } from './label-list'
import { MergeLabelDialog } from './merge-label-dialog'
import { DuplicateName, labelKey, policyCountText, sameName, type LabelEntry } from './types'
import { useNarrow } from './use-narrow'
import '@/components/policies.css'
import './labels.css'

const SORTS = { name: 'labels.sort.name', used: 'labels.sort.used', newest: 'labels.sort.newest' } as const
type Sort = keyof typeof SORTS

// Below this width the page shows the list and the open label one at a time.
const NARROW = 860

function sortEntries(entries: LabelEntry[], sort: Sort) {
  // Entries arrive sorted by name, and sorting is stable, so ties stay by name.
  if (sort === 'used') return entries.toSorted((a, b) => b.policies.length - a.policies.length)
  if (sort === 'newest') return entries.toSorted((a, b) => compareText(b.record?.createdAt ?? '', a.record?.createdAt ?? ''))
  return entries
}

/** The delete or merge window, or the policy sheet, of one label. */
type LabelWindow = {
  kind: 'delete' | 'merge' | 'choose'
  name: string
  from: 'row' | 'pane'
  open: boolean
  /** The label a merge keeps. */
  keep: string
  isSaving: boolean
  error: string
  /** What the window showed when it was sent: the change itself must not rewrite its text. */
  sent?: LabelEntry[]
}

/** The element to focus once it is on screen. */
type FocusTarget = { attribute: 'data-label-heading' | 'data-label-edit' | 'data-label-row' | 'data-label-more' | 'id'; value: string }

const NEW_BUTTON: FocusTarget = { attribute: 'id', value: 'labels-new' }

const findTarget = ({ attribute, value }: FocusTarget) => [...document.querySelectorAll<HTMLElement>(`[${attribute}]`)].find((element) => element.getAttribute(attribute) === value)

export function LabelsPage() {
  const { t } = useTranslation('policies')
  const skippedText = (count: number) => count
    ? t(count === 1 ? 'labels.errors.skippedOne' : 'labels.errors.skippedMany', { policies: policyCountText(count), max: MAX_POLICY_LABELS })
    : undefined
  const renameHint = (count: number) => count
    ? (count === 1 ? t('labels.form.renameHintOne') : t('labels.form.renameHintMany', { n: count }))
    : t('labels.form.hintDefault')
  const { labels, labelRecords, hasLoaded, isLoading, error, refetch, refetchNames, create, update, remove, merge, choosePolicies } = useLabels()
  const { policies, isLoading: policiesLoading, error: policiesError, refetch: refetchPolicies } = usePolicies()
  const { role } = useWorkspaceRole()
  const navigate = useWorkspaceNavigate()
  const canManage = canWriteLabels(role)
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'all' | 'unused'>('all')
  const [sort, setSort] = useState<Sort>('name')
  const [editor, setEditor] = useState<{ mode: 'create'; name?: string } | { mode: 'edit'; name: string } | null>(null)
  const [dialog, setDialog] = useState<LabelWindow | null>(null)
  const [removingId, setRemovingId] = useState('')
  const focusTarget = useRef<FocusTarget | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useSlashFocus(searchRef)
  const [narrow, rootRef, rootElement] = useNarrow(NARROW)
  const location = useLocation()
  const historyNavigate = useNavigate()
  // True when the open label was reached from the list, so going back is one step in the history.
  const cameFromList = Boolean((location.state as { fromList?: boolean } | null)?.fromList)
  // The label the narrow page is showing, so that going back can return focus to its row.
  const openedName = useRef<string | null>(null)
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
  const linked = named(entries)
  // The phone's Back and Forward buttons change the address: an edit of a label it stops naming goes, and so does
  // a new label's form when the address moves at all.
  const [seenParam, setSeenParam] = useState(openParam)
  if (openParam !== seenParam) {
    setSeenParam(openParam)
    if (editor?.mode === 'edit' ? openParam === null : narrow && editor?.mode === 'create') setEditor(null)
    // The same goes for the policy sheet of a label the phone has left.
    if (narrow && openParam === null && dialog?.kind === 'choose' && !dialog.isSaving) setDialog({ ...dialog, open: false })
  }
  const creating = canManage && editor?.mode === 'create'
  // A label that goes away while it is being edited takes its form with it, so saving cannot bring it back.
  const editing = canManage && editor?.mode === 'edit' && labels.includes(editor.name)
  // A wide page always has a label open. A narrow one opens it only when the address asks for it.
  // A label being edited stays open even if the search or the tab no longer lists it.
  const selected = editor?.mode === 'edit' ? linked ?? visible[0] : narrow ? linked : named(visible) ?? visible[0]
  const failed = !isLoading && Boolean(error) && !hasLoaded
  const isEmpty = !isLoading && !failed && labels.length === 0
  const showOne = narrow && !isLoading && !failed && Boolean(linked)

  useEffect(() => {
    if (showOne && linked) {
      if (openedName.current === null) rootElement.current?.scrollIntoView({ block: 'start' })
      openedName.current = linked.name
    } else if (narrow && !showOne && openedName.current !== null) {
      focusTarget.current = { attribute: 'data-label-row', value: openedName.current }
      openedName.current = null
    }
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
    // Opening a label from the narrow list is a new page to the phone's back button.
    if (narrow && !linked && !next.has('settings')) setParams(next, { state: { fromList: true } })
    else setParams(next, { replace: true, state: window.history.state?.usr })
  }

  function closeLabel() {
    if (!onPage.current) return
    const next = new URLSearchParams(window.location.search)
    // Stepping back while Settings is open over the page would close Settings instead.
    if (cameFromList && !next.has('settings')) return void historyNavigate(-1)
    next.delete('label')
    setParams(next, { replace: true, state: window.history.state?.usr })
  }

  function select(entry: LabelEntry, chosen = false) {
    // On a narrow page arrow keys only move through the list; choosing a row leaves it.
    if (narrow && !chosen) return
    setEditor(null)
    setOpenParam(labelKey(entry))
    if (narrow) focusTarget.current = { attribute: 'data-label-heading', value: entry.name }
  }

  function startEdit(entry: LabelEntry) {
    if (!canManage) return
    setOpenParam(labelKey(entry))
    setEditor({ mode: 'edit', name: entry.name })
  }

  function cancelEditor() {
    if (editor?.mode !== 'edit') focusTarget.current = NEW_BUTTON
    // The search may have hidden the edited label, and its Edit button with it.
    else if (narrow || visible.some((entry) => entry.name === editor.name)) focusTarget.current = { attribute: 'data-label-edit', value: editor.name }
    else searchRef.current?.focus()
    setEditor(null)
  }

  function ask(kind: LabelWindow['kind'], name: string, from: LabelWindow['from'], keep = '') {
    if (canManage) setDialog({ kind, name, from, keep, open: true, isSaving: false, error: '' })
  }
  const changeDialog = (change: Partial<LabelWindow>) => setDialog((current) => current && { ...current, ...change })

  const showPolicies = (name: string) => navigate(`/policies?label=${encodeURIComponent(name)}`)

  /** The server has the last word on names: someone else may have taken one since the list loaded. */
  async function saveName<T>(name: string, save: () => Promise<T>) {
    try {
      return await save()
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status !== 409) throw cause
      await refetch()
      throw new DuplicateName(name)
    }
  }

  async function submitCreate(values: LabelValues) {
    // A name that only exists on policies may still be added to the library.
    const taken = labelRecords.find((label) => sameName(label.name, values.name))
    if (taken) throw new DuplicateName(taken.name)
    const record = await saveName(values.name, () => create(values))
    focusTarget.current = { attribute: 'data-label-heading', value: record.name }
    setOpenParam(record.id)
    setEditor(null)
    setQuery('')
    setTab('all')
    toast.success(t('labels.page.created', { name: record.name }))
  }

  async function submitEdit(oldName: string, values: LabelValues) {
    const record = recordByName.get(oldName)
    const renamed = values.name !== oldName
    if (!renamed && values.color === labelColor(oldName, record?.color) && values.description === (record?.description ?? '')) return cancelEditor()
    // Renaming onto another label would silently merge the two on every policy.
    const taken = renamed && labels.find((other) => other !== oldName && sameName(other, values.name))
    if (taken) throw new DuplicateName(taken)
    // A label that only exists on policies joins the library first, under the name the policies have.
    const input: LabelInput = { ...values, name: oldName }
    const target = record ?? await create(input)
    // Follow the label by id from here on: its name may be about to change.
    setOpenParam(target.id)
    if (record || renamed) await saveName(values.name, () => update(target.id, values))
    focusTarget.current = { attribute: 'data-label-edit', value: values.name }
    setEditor(null)
    setQuery('')
    toast.success(t('labels.page.saved'))
  }

  function openExisting(name: string) {
    // Two entries can differ only in capitals, so the exact name comes first.
    const entry = entries.find((other) => other.name === name) ?? entries.find((other) => sameName(other.name, name))
    if (!entry) return
    focusTarget.current = { attribute: 'data-label-heading', value: entry.name }
    setOpenParam(labelKey(entry))
    setEditor(null)
    setQuery('')
    setTab('all')
  }

  /** A label that only exists on policies joins the library first: the server changes labels by id. */
  async function recordId(name: string) {
    const record = recordByName.get(name) ?? labelRecords.find((label) => sameName(label.name, name))
    return record?.id ?? (await create({ name })).id
  }

  /** Sends what the window asks for. It stays open with its choices unless this succeeds or the label is gone. */
  async function send(verb: 'deleted' | 'merged' | 'saved', change: () => Promise<void>) {
    changeDialog({ isSaving: true, error: '', sent: entries })
    const opened = shownParam()
    const failure = verb === 'deleted' ? 'labels.errors.notDeleted' : verb === 'merged' ? 'labels.errors.notMerged' : 'labels.errors.saveFailed'
    try {
      // Creating a label that was removed meanwhile would bring it back.
      if (!dialog || !labels.includes(dialog.name)) throw new ApiError(t('labels.types.gone'), 404)
      await change()
      changeDialog({ open: false, isSaving: false })
    } catch (cause) {
      const refused = cause instanceof ApiError && cause.status < 500 ? cause : null
      // A refusal means the page is out of date, so show what is there now.
      const names = refused ? await refetchNames() : []
      // Something else may be what is missing: only a label that is gone ends the window.
      if (refused?.status === 404 && dialog && ![dialog.name, dialog.keep || dialog.name].every((name) => names.includes(name))) return void await leaveGone(opened)
      changeDialog({ isSaving: false, sent: undefined, error: refused?.message ?? t(failure) })
    }
  }

  /** Someone else merged or deleted a label: say so, and go back to the list. */
  async function leaveGone(opened: string | null) {
    toast.error(t('labels.types.gone'))
    openedName.current = null
    await refetchNames()
    changeDialog({ open: false, isSaving: false })
    // The phone's Back button may have left the label already; stepping back again would leave the page.
    if (shownParam() === opened) closeLabel()
  }

  /** The label the address names right now, which the phone's Back button may have changed during a save. */
  const shownParam = () => new URLSearchParams(window.location.search).get('label')

  function confirmDelete() {
    if (!dialog) return
    const { name } = dialog
    // Every spelling of the name goes with it.
    const rest = visible.filter((entry) => entry.name === name || !sameName(entry.name, name))
    const index = rest.findIndex((entry) => entry.name === name)
    const next = rest[index + 1] ?? rest[index - 1]
    const inUse = dialogEntry.policies.length > 0
    void send('deleted', async () => {
      const id = await recordId(name)
      await remove(id, inUse)
      // Deleting another label from its row leaves the open one as it is.
      const wasOpen = selected !== undefined && sameName(name, selected.name)
      focusTarget.current = next ? { attribute: wasOpen && !narrow ? 'data-label-heading' : 'data-label-row', value: next.name } : NEW_BUTTON
      if (wasOpen && narrow) {
        if (shownParam() === id || shownParam() === selected.name) {
          openedName.current = null
          closeLabel()
        }
      } else if (wasOpen && next) setOpenParam(labelKey(next))
      toast.success(t('labels.page.deleted', { name }))
    })
  }

  function confirmMerge() {
    if (!dialog) return
    const { name, keep } = dialog
    void send('merged', async () => {
      const id = await recordId(name)
      const { label, updatedCount } = await merge(id, await recordId(keep))
      setQuery('')
      setTab('all')
      // On a phone, leaving the merged label while this ran means staying on the list.
      const left = narrow && linked?.name === name && shownParam() !== id && shownParam() !== name
      focusTarget.current = { attribute: left ? 'data-label-row' : 'data-label-heading', value: label.name }
      if (!left) {
        // The merged label leaves the page before the address moves: that is not a step back to the list.
        openedName.current = null
        setOpenParam(label.id)
      }
      toast.success(`${t('labels.page.merged', { name: label.name })}${updatedCount ? ` ${t('labels.page.updatedCount', { policies: policyCountText(updatedCount) })}` : ''}`)
    })
  }

  function confirmPolicies(add: string[], removed: string[]) {
    if (!dialog) return
    const { name } = dialog
    void send('saved', async () => {
      const id = await recordId(name)
      const { updatedCount, skipped } = await choosePolicies(id, { add, remove: removed })
      // The Unused list drops a label that now has policies, so show it in the full one.
      setTab('all')
      // On a phone, Back during the save means staying on the list.
      if (!narrow || shownParam() !== null) {
        setOpenParam(id)
        focusTarget.current = { attribute: 'id', value: 'labels-choose' }
      }
      toast.success(t('labels.page.updatedCount', { policies: policyCountText(updatedCount) }), { description: skippedText(skipped) })
    })
  }

  /** Takes the label off one policy from its entry, with a way back. */
  async function removeFromPolicy(name: string, policy: Policy) {
    setRemovingId(policy.id)
    try {
      const id = await recordId(name)
      setOpenParam(id)
      await choosePolicies(id, { add: [], remove: [policy.id] })
      focusTarget.current = { attribute: 'data-label-heading', value: name }
      toast.success(t('labels.page.removedFromPolicy', { name: formatPolicyDisplayName(policy.name) }), { action: { label: t('labels.page.undo'), onClick: () => void putBack(id, policy.id) } })
    } catch (cause) {
      await removalFailed(cause)
    } finally {
      setRemovingId('')
    }
  }

  async function putBack(id: string, policyId: string) {
    try {
      const { skipped } = await choosePolicies(id, { add: [policyId], remove: [] })
      if (skipped) toast.error(skippedText(skipped))
    } catch (cause) {
      await removalFailed(cause)
    }
  }

  async function removalFailed(cause: unknown) {
    const refused = cause instanceof ApiError && cause.status < 500 ? cause : null
    if (refused) await refetchNames()
    toast.error(refused?.status === 404 && refused.message.startsWith('This label') ? t('labels.types.gone') : refused?.message ?? t('labels.errors.saveFailed'))
  }

  /** The edit form found its name taken: close it and offer to merge into that label. */
  function mergeFromForm(name: string, taken: string) {
    setEditor(null)
    // A refusal from the server carries the typed spelling.
    ask('merge', name, 'pane', labels.includes(taken) ? taken : labels.find((label) => sameName(label, taken)))
  }

  function dialogFocus() {
    // After a change the label's heading or row takes focus, once it is on screen.
    if (!dialog || dialog.open || focusTarget.current) return false
    if (dialog.kind === 'choose') return findTarget({ attribute: 'id', value: 'labels-choose' }) ?? false
    return findTarget({ attribute: dialog.from === 'row' ? 'data-label-row' : 'data-label-more', value: dialog.name }) ?? false
  }

  const canMerge = canManage && new Set(entries.map((entry) => entry.name.toLocaleLowerCase())).size > 1
  const dialogEntries = dialog?.sent ?? entries
  // A change reaches every spelling of the name, so the window counts them all, each policy once.
  const spellings = dialogEntries.filter((entry) => sameName(entry.name, dialog?.name ?? ''))
  const dialogEntry: LabelEntry = {
    name: dialog?.name ?? '',
    record: spellings.find((entry) => entry.record)?.record,
    policies: [...new Map(spellings.flatMap((entry) => entry.policies).map((policy) => [policy.id, policy])).values()].sort((a, b) => policies.indexOf(a) - policies.indexOf(b)),
  }
  const windowProps = { entry: dialogEntry, isSaving: dialog?.isSaving ?? false, error: dialog?.error ?? '', finalFocus: dialogFocus, onClose: () => { if (!dialog?.isSaving) changeDialog({ open: false }) } }

  const newLabelButton = <Button size="page" id="labels-new" className={`primary-action library-new${narrow ? ' labels-new-round' : ''}`} aria-label={t('labels.page.newLabel')} onClick={() => setEditor({ mode: 'create' })}><Plus aria-hidden="true" />{!narrow && t('labels.page.newLabel')}</Button>

  // Wide, the form takes the right half; narrow, it is a sheet over whatever is on screen.
  const formProps = { sheet: narrow, onCancel: cancelEditor, onOpenExisting: openExisting }
  const editedName = editing && editor?.mode === 'edit' ? editor.name : ''
  const editedRecord = recordByName.get(editedName)
  const form = creating && editor?.mode === 'create'
    ? <LabelForm key="create" {...formProps} title={t('labels.page.newLabel')} initial={{ name: editor.name ?? '', color: 'blue', description: '' }} hint={t('labels.form.hintDefault')} submitLabel={t('labels.form.create')} pendingLabel={t('labels.form.creating')} onSubmit={submitCreate} />
    : editedName
      ? <LabelForm key="edit" {...formProps} title={t('labels.form.editTitle')} initial={{ name: editedName, color: labelColor(editedName, editedRecord?.color), description: editedRecord?.description ?? '' }}
        hint={renameHint(countsKnown ? policiesByLabel.get(editedName)?.length ?? 0 : 0)} submitLabel={t('labels.form.saveChanges')} pendingLabel={t('labels.form.saving')} onSubmit={(values) => submitEdit(editedName, values)} onMergeInto={(keep) => mergeFromForm(editedName, keep)} />
      : null

  const open = (!narrow && form) || (selected && <LabelDetail key={labelKey(selected)} entry={selected} colorOf={(name) => recordByName.get(name)?.color} canManage={canManage} narrow={narrow}
    policiesLoading={policiesLoading} policiesError={policiesError} onRetryPolicies={() => void refetchPolicies()}
    onEdit={() => startEdit(selected)} onDelete={() => ask('delete', selected.name, 'pane')} onMerge={canMerge ? () => ask('merge', selected.name, 'pane') : undefined} onShowPolicies={() => showPolicies(selected.name)} onChoose={() => ask('choose', selected.name, 'pane')}
    onRemovePolicy={(policy) => void removeFromPolicy(selected.name, policy)} removingId={removingId} />)

  // A name the search did not find can be created, if it is one a label may have.
  const wanted = query.trim()
  const canCreateWanted = canManage && wanted.length >= 2 && wanted.length <= 32 && !labels.some((name) => sameName(name, wanted))

  function body() {
    if (isLoading) return <LabelListSkeleton narrow={narrow} />
    if (failed) return <StateView kind="error" title={t('labels.page.loadErrorTitle')} description={t('labels.page.loadErrorBody')} action={{ label: t('labels.page.tryAgain'), onClick: () => void refetch() }} />
    if (isEmpty) return (!narrow && form) || <StateView kind="empty" illustration={<LabelsIllustration />} title={t('labels.page.emptyTitle')}
      description={canManage ? t('labels.page.emptyManage') : t('labels.page.emptyRead')}
      action={canManage ? { id: 'labels-new', label: t('labels.page.createLabel'), icon: Plus, onClick: () => setEditor({ mode: 'create' }) } : undefined} />
    if (showOne) return <>
      <Button variant="ghost" className="labels-back" onClick={closeLabel}><ArrowLeft aria-hidden="true" />{t('labels.title')}</Button>
      {open}
    </>

    return <>
      <div className="library-toolbar">
        {canManage && <nav className="library-lens-tabs" aria-label={t('labels.page.views')}>
          <button type="button" className={`library-lens-tab${unusedOnly ? '' : ' is-active'}`} aria-pressed={!unusedOnly} onClick={() => { setEditor(null); setTab('all') }}>{t('labels.page.allLabels')}</button>
          <button type="button" className={`library-lens-tab${unusedOnly ? ' is-active' : ''}`} aria-pressed={unusedOnly} aria-label={unused.length ? t('labels.page.unusedCount', { n: unused.length }) : t('labels.page.unused')} disabled={!countsKnown} onClick={() => { setEditor(null); setTab('unused') }}>
            {t('labels.page.unused')}{unused.length > 0 && <span className="library-lens-count">{unused.length}</span>}
          </button>
        </nav>}
        <div className="library-toolbar-controls">
          <label className="library-search">
            <Search aria-hidden="true" />
            <span className="sr-only">{t('labels.page.search')}</span>
            <Input ref={searchRef} value={query} placeholder={t('labels.page.search')} autoComplete="off" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setQuery('') }} />
            {query
              ? <button type="button" aria-label={t('labels.page.clearSearch')} onClick={() => setQuery('')}><X aria-hidden="true" /></button>
              : !narrow && <kbd aria-hidden="true">/</kbd>}
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="sm" className="library-sort-button" aria-label={t('labels.page.sortAria', { sort: t(SORTS[sort]) })} />}>
              <ArrowUpDown aria-hidden="true" /><span>{t(SORTS[sort])}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuRadioGroup value={sort} onValueChange={(value) => {
                // Keep the label that is open, wherever it moves to.
                if (selected) setOpenParam(labelKey(selected))
                setSort(value as Sort)
              }}>
                {Object.entries(SORTS).map(([value]) => <DropdownMenuRadioItem key={value} value={value} closeOnClick>{t(SORTS[value as Sort])}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {!visible.length && !form
        ? search
          ? <StateView kind="no-results" size="section" title={t('labels.page.noMatch', { q: wanted })} description={t('labels.page.noMatchBody')} action={{ label: t('labels.page.clearSearch'), onClick: () => setQuery('') }}
            secondaryAction={canCreateWanted ? { label: t('labels.page.createWanted', { q: wanted }), onClick: () => { setEditor({ mode: 'create', name: wanted }); setQuery('') } } : undefined} />
          : <StateView kind="done" size="section" title={t('labels.page.allInUse')} description={t('labels.page.allInUseBody')} action={{ label: t('labels.page.showAll'), onClick: () => setTab('all') }} />
        : <div className="labels-split">
          <LabelList entries={visible} openKey={!narrow && !creating && selected ? labelKey(selected) : undefined} countsKnown={countsKnown} canManage={canManage} narrow={narrow}
            onSelect={select} onEdit={startEdit} onDelete={(entry) => ask('delete', entry.name, 'row')} onMerge={canMerge ? (entry) => ask('merge', entry.name, 'row') : undefined} onShowPolicies={(entry) => showPolicies(entry.name)} />
          {!narrow && open}
        </div>}
    </>
  }

  return <MainPage className={`policy-library labels-page${narrow ? ' is-narrow' : ''}`}>
    <div ref={rootRef}>
      {!showOne && <MainPageHeader
        title={t('labels.title')}
        count={isLoading || failed ? '—' : labels.length}
        actions={canManage && !isLoading && !failed && !isEmpty && newLabelButton}
      />}

      {!isLoading && error && hasLoaded && <StateNotice kind="error" message={t('labels.page.refreshFailed')} action={{ label: t('labels.page.tryAgain'), onClick: () => void refetch() }} />}

      {body()}
      {narrow && form}
    </div>

    <DeleteLabelDialog {...windowProps} open={canManage && dialog?.kind === 'delete' && dialog.open} onDelete={confirmDelete}
      onMerge={canMerge ? () => changeDialog({ kind: 'merge', error: '' }) : undefined} />
    <MergeLabelDialog {...windowProps} open={canManage && dialog?.kind === 'merge' && dialog.open} entries={dialogEntries} keep={dialog?.keep ?? ''}
      onKeep={(keep) => changeDialog({ keep, error: '' })} onMerge={confirmMerge} />
    <ChoosePoliciesSheet {...windowProps} open={canManage && dialog?.kind === 'choose' && dialog.open} sheet={narrow} policies={policies} onSave={confirmPolicies} />
  </MainPage>
}
