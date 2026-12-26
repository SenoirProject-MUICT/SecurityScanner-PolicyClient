import { useId, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ListFilter, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { rangeError } from '@/libs/audit-log/dates'
import { auditCategories } from '@/libs/audit-log/describe'
import { noFilters, rangeOptions, type AuditFilters } from '@/libs/audit-log/filters'
import type { AuditPerson } from '@/libs/audit-log/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import './audit-log.css'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  filters: AuditFilters
  /** How many filters are on, shown on the button. */
  active: number
  people: AuditPerson[]
  peopleFailed: boolean
  onApply: (filters: AuditFilters) => void
}

export function AuditFiltersSheet({ open, onOpenChange, active, ...form }: Props) {
  const isPhone = useIsMobile()
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetTrigger render={<Button variant="outline" className="audit-action" />}>
      <ListFilter aria-hidden="true" />Filters{active > 0 && <>{' '}<span className="audit-muted">{active}</span></>}
    </SheetTrigger>
    <SheetContent side={isPhone ? 'bottom' : 'right'} className="audit-sheet">
      <SheetHeader>
        <SheetTitle>Filters</SheetTitle>
        <SheetDescription className="sr-only">Choose which entries to show.</SheetDescription>
      </SheetHeader>
      {/* Mounted only while open, so the draft always starts from what is on. */}
      {open && <FilterForm {...form} onApply={(next) => { form.onApply(next); onOpenChange(false) }} />}
    </SheetContent>
  </Sheet>
}

function Choice({ name, checked, onChange, children }: { name: string; checked: boolean; onChange: () => void; children: ReactNode }) {
  return <label className="audit-choice"><input type="radio" name={name} checked={checked} onChange={onChange} />{children}</label>
}

function FilterForm({ filters, people, peopleFailed, onApply }: Pick<Props, 'filters' | 'people' | 'peopleFailed' | 'onApply'>) {
  const [draft, setDraft] = useState(filters)
  const [find, setFind] = useState('')
  const [error, setError] = useState<string | null>(null)
  const toRef = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const set = (next: Partial<AuditFilters>) => setDraft((current) => ({ ...current, ...next }))
  const setDate = (next: Partial<AuditFilters>) => { set(next); setError(null) }
  const needle = find.trim().toLocaleLowerCase()
  const shown = people.filter((person) => person.name.toLocaleLowerCase().includes(needle))

  function submit() {
    if (draft.range !== 'custom') return onApply({ ...draft, from: '', to: '' })
    const found = rangeError(draft.from, draft.to)
    if (found) {
      setError(found)
      toRef.current?.focus()
      return
    }
    onApply(draft.from || draft.to ? draft : { ...draft, range: 'any' })
  }

  return <form className="audit-sheet-form" noValidate onSubmit={(event) => { event.preventDefault(); submit() }}>
    <div className="audit-sheet-body">
      <fieldset>
        <legend>When</legend>
        <div className="audit-choices">
          {rangeOptions.map((option) => <Choice key={option.value} name="range" checked={draft.range === option.value} onChange={() => setDate({ range: option.value })}>{option.label}</Choice>)}
        </div>
        {draft.range === 'custom' && <>
          <div className="audit-dates">
            <label>From<input type="date" value={draft.from} onChange={(event) => setDate({ from: event.target.value })} /></label>
            <label>To<input ref={toRef} type="date" value={draft.to} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} onChange={(event) => setDate({ to: event.target.value })} /></label>
          </div>
          {error
            ? <p id={errorId} role="alert" className="audit-date-error"><AlertCircle aria-hidden="true" />{error}</p>
            : <p className="audit-hint">Both days are included. You can fill in only one.</p>}
        </>}
      </fieldset>
      <fieldset>
        <legend>Kind of action</legend>
        <div className="audit-choices">
          <Choice name="category" checked={!draft.category} onChange={() => set({ category: '' })}>Any kind</Choice>
          {auditCategories.map((item) => <Choice key={item.value} name="category" checked={draft.category === item.value} onChange={() => set({ category: item.value })}>{item.label}</Choice>)}
        </div>
      </fieldset>
      <fieldset>
        <legend>Person</legend>
        <label className="audit-search audit-find">
          <Search aria-hidden="true" />
          <input type="search" aria-label="Find a person" placeholder="Find a person" autoComplete="off" value={find}
            onChange={(event) => setFind(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }} />
        </label>
        {peopleFailed && <p role="status" className="audit-hint">People couldn’t be loaded. Close the filters and open them to try again.</p>}
        <div className="audit-people">
          <Choice name="person" checked={!draft.actorId} onChange={() => set({ actorId: '' })}>Anyone</Choice>
          {shown.map((person) => <Choice key={person.id} name="person" checked={draft.actorId === person.id} onChange={() => set({ actorId: person.id })}>{person.name}</Choice>)}
        </div>
        <p className="audit-hint">Includes people who have left the workspace.</p>
      </fieldset>
    </div>
    <SheetFooter className="audit-sheet-actions">
      <Button type="button" variant="ghost" className="audit-action" onClick={() => { setDraft({ ...noFilters, q: draft.q }); setError(null) }}>Clear all</Button>
      <Button type="submit" className="audit-action audit-apply">Apply filters</Button>
    </SheetFooter>
  </form>
}
