import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Plus, Search, Tag, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useLabels } from '@/libs/labels/hooks'
import { usePolicies } from '@/libs/policies/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canWriteLabels } from '@/libs/workspaces/permissions'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { LabelNameForm } from './label-name-form'
import { LabelRow } from './label-row'
import { RemoveLabelDialog } from './remove-label-dialog'
import './labels.css'

type Editor = { mode: 'create' } | { mode: 'rename'; name: string } | null

const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase()
const duplicateMessage = 'A label with this name already exists.'

export function LabelsPage() {
  const { labels, labelRecords, isLoading, error, refetch, create, update, remove } = useLabels()
  const { policies, isLoading: policiesLoading, error: policiesError } = usePolicies()
  const { role } = useWorkspaceRole()
  const navigate = useWorkspaceNavigate()
  const canManage = canWriteLabels(role)
  const [editor, setEditor] = useState<Editor>(null)
  const [filter, setFilter] = useState('')
  const [removal, setRemoval] = useState<{ name: string; open: boolean } | null>(null)
  const [isRemoving, setRemoving] = useState(false)
  // The label to focus once its row is on screen again.
  const focusName = useRef<string | null>(null)
  const removedRef = useRef(false)
  const newButtonRef = useRef<HTMLButtonElement>(null)
  const emptyButtonRef = useRef<HTMLButtonElement>(null)

  const countsKnown = !policiesLoading && !policiesError
  const countFor = (name: string) => policies.filter((policy) => policy.labels.includes(name)).length
  const recordFor = (name: string) => labelRecords.find((label) => label.name === name)
  const query = filter.trim().toLocaleLowerCase()
  const visible = labels.filter((name) => name.toLocaleLowerCase().includes(query))
  const isEmpty = !isLoading && !error && labels.length === 0
  const browse = (name: string) => navigate(`/policies?label=${encodeURIComponent(name)}`)

  // After the editor closes, put focus back on the label it was about, wherever it now sorts.
  useEffect(() => {
    if (focusName.current === null) return
    const target = [...document.querySelectorAll<HTMLElement>('[data-label-name]')].find((element) => element.dataset.labelName === focusName.current)
    if (!target) return
    target.focus()
    focusName.current = null
  })

  function cancelCreate() {
    setEditor(null)
    requestAnimationFrame(() => (newButtonRef.current ?? emptyButtonRef.current)?.focus())
  }

  function cancelRename(name: string) {
    focusName.current = name
    setEditor(null)
  }

  async function submitCreate(name: string) {
    // A name that only exists on policies may still be added to the library.
    if (labelRecords.some((label) => sameName(label.name, name))) throw new Error(duplicateMessage)
    await create(name)
    focusName.current = name
    setEditor(null)
    setFilter('')
    toast.success('Label created', { description: name })
  }

  async function submitRename(oldName: string, name: string) {
    if (name === oldName) return cancelRename(oldName)
    // Renaming onto another label would silently merge the two on every policy.
    if (labels.some((other) => other !== oldName && sameName(other, name))) throw new Error(duplicateMessage)
    const record = recordFor(oldName) ?? await create(oldName)
    await update(record.id, name)
    focusName.current = name
    setEditor(null)
    setFilter('')
    toast.success('Label updated', { description: name })
  }

  async function confirmRemove() {
    if (!removal) return
    setRemoving(true)
    try {
      const record = recordFor(removal.name) ?? await create(removal.name)
      await remove(record.id)
      removedRef.current = true
      setRemoval({ ...removal, open: false })
      toast.success('Label removed', { description: removal.name })
    } catch (cause) {
      toast.error('Could not remove label', { description: cause instanceof Error ? cause.message : 'Please try again.' })
    } finally {
      setRemoving(false)
    }
  }

  const newLabelButton = (ref: typeof newButtonRef) => canManage && <Button ref={ref} className="labels-pill" onClick={() => setEditor({ mode: 'create' })}><Plus data-icon="inline-start" />New label</Button>

  return <div className="labels-page">
    <header className="labels-header">
      <h1>Labels</h1>
      <span className="labels-total">{isLoading || error ? '—' : labels.length}</span>
      <div className="labels-header-actions">
        <Button variant="outline" className="labels-pill" onClick={() => navigate('/policies')}>Browse policies</Button>
        {!(isEmpty && !editor) && newLabelButton(newButtonRef)}
      </div>
    </header>

    {!isLoading && !error && labels.length > 0 && <div className="labels-filter">
      <Search aria-hidden="true" />
      <Input type="search" aria-label="Filter labels" placeholder="Filter labels" value={filter} onChange={(event) => setFilter(event.target.value)} />
      {filter && <button type="button" aria-label="Clear filter" onClick={() => setFilter('')}><X aria-hidden="true" /></button>}
    </div>}

    {!isLoading && error && labels.length > 0 && <div className="page-alert" role="alert"><span>Could not refresh labels: {error}</span><Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></div>}

    {!isLoading && error && !labels.length ? <Empty className="labels-empty-state" role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertCircle /></EmptyMedia>
        <EmptyTitle>Could not load labels</EmptyTitle>
        <EmptyDescription>{error}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button variant="outline" className="labels-pill" onClick={() => void refetch()}>Try again</Button></EmptyContent>
    </Empty>
      : isEmpty && !editor ? <Empty className="labels-empty-state">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Tag /></EmptyMedia>
        <EmptyTitle>No labels yet</EmptyTitle>
        <EmptyDescription>{canManage
          ? 'Labels group related policies. Create one here, then choose it when you create or edit a policy.'
          : 'Labels group related policies. A security admin or the workspace owner creates them here.'}</EmptyDescription>
      </EmptyHeader>
      {canManage && <EmptyContent>{newLabelButton(emptyButtonRef)}</EmptyContent>}
    </Empty>
      : query && !visible.length && !editor ? <Empty className="labels-empty-state">
        <EmptyHeader><EmptyTitle>No labels match “{filter.trim()}”</EmptyTitle></EmptyHeader>
        <EmptyContent><Button variant="outline" className="labels-pill" onClick={() => setFilter('')}>Clear filter</Button></EmptyContent>
      </Empty>
        : <div className="labels-table" role="table" aria-label="Labels">
          <div className="labels-row labels-head" role="row">
            <span role="columnheader">Label</span><span role="columnheader">Policies</span><span role="columnheader">Created by</span><span role="columnheader"><span className="sr-only">Actions</span></span>
          </div>
          {editor?.mode === 'create' && <div className="labels-editor" role="row"><div role="cell" aria-colspan={4}>
            <LabelNameForm hint="2–32 characters · Enter to create, Esc to cancel" submitLabel="Create label" pendingLabel="Creating…" onSubmit={submitCreate} onCancel={cancelCreate} />
          </div></div>}
          {isLoading ? <div role="row"><div role="cell" aria-colspan={4}><div role="status" aria-label="Loading labels">
            {[96, 112, 84, 130].map((width) => <div className="labels-skeleton" key={width}><Skeleton style={{ width }} /></div>)}
          </div></div></div>
            // Keyed by name: saving a policy-only label creates its record partway through, and the open form must survive that.
            : visible.map((name) => {
              const record = recordFor(name)
              const count = countsKnown ? countFor(name) : undefined
              if (canManage && editor?.mode === 'rename' && editor.name === name) {
                return <div className="labels-editor" role="row" key={name}><div role="cell" aria-colspan={4}>
                  <LabelNameForm initialName={name} hint={count ? `Also renames it on ${count} ${count === 1 ? 'policy' : 'policies'}.` : 'Policies that use it are renamed too.'} submitLabel="Save" pendingLabel="Saving…" onSubmit={(next) => submitRename(name, next)} onCancel={() => cancelRename(name)} />
                </div></div>
              }
              return <LabelRow key={name} name={name} createdBy={record?.createdBy} createdByAvatarUrl={record?.createdByAvatarUrl} count={count} canManage={canManage}
                onRename={() => { if (canManage) setEditor({ mode: 'rename', name }) }}
                onRemove={() => { if (canManage) { removedRef.current = false; setRemoval({ name, open: true }) } }}
                onBrowse={() => browse(name)} />
            })}
        </div>}

    <RemoveLabelDialog
      open={canManage && Boolean(removal?.open)}
      name={removal?.name ?? ''}
      count={removal ? countFor(removal.name) : 0}
      isRemoving={isRemoving}
      onClose={() => setRemoval((current) => current && { ...current, open: false })}
      onRemove={() => void confirmRemove()}
      onBrowse={() => { if (removal) browse(removal.name) }}
      finalFocus={() => removedRef.current
        ? (newButtonRef.current ?? emptyButtonRef.current)
        : [...document.querySelectorAll<HTMLElement>('.labels-more')].find((element) => element.getAttribute('aria-label') === `Actions for ${removal?.name}`) ?? newButtonRef.current}
    />
  </div>
}
