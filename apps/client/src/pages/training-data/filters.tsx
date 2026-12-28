import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { compareNames } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { TrainingFilters } from '@/libs/training-data/api'
import { ListFilter } from 'lucide-react'
import { filterLabels, humanize, severities, type FilterNames } from './format'

export function TrainingFiltersSheet({ filters, names, optionsFailed, onApply }: {
  filters: TrainingFilters; names: FilterNames; optionsFailed: boolean; onApply: (filters: TrainingFilters) => void
}) {
  const [open, setOpen] = useState(false)
  const isPhone = useIsMobile()
  const active = filterLabels(filters, names).length
  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger render={<Button variant="outline" />}>
      <ListFilter aria-hidden="true" />Filters{active > 0 && <span className="training-quiet">{active}</span>}
    </SheetTrigger>
    <SheetContent side={isPhone ? 'bottom' : 'right'} className="training-sheet">
      <SheetHeader>
        <SheetTitle>Filters</SheetTitle>
        <SheetDescription className="sr-only">Choose which training samples to show.</SheetDescription>
      </SheetHeader>
      {open && <FilterForm filters={filters} names={names} optionsFailed={optionsFailed} onApply={(next) => { onApply(next); setOpen(false) }} />}
    </SheetContent>
  </Sheet>
}

function FilterForm({ filters, names, optionsFailed, onApply }: {
  filters: TrainingFilters; names: FilterNames; optionsFailed: boolean; onApply: (filters: TrainingFilters) => void
}) {
  const [draft, setDraft] = useState(filters)
  const badDates = Boolean(draft.from_date && draft.to_date && draft.from_date > draft.to_date)
  function update<K extends keyof TrainingFilters>(key: K, value: TrainingFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value || undefined }))
  }

  return <form className="training-sheet-form" onSubmit={(event) => {
    event.preventDefault()
    if (!badDates) onApply(draft)
  }}>
    <div className="training-sheet-body training-filter-fields">
      {optionsFailed && <p role="status" className="training-quiet">Some choices are unavailable. Options from the loaded samples are still shown.</p>}
      <label className="training-checkbox"><input type="checkbox" checked={Boolean(draft.disagreements_only)} onChange={(event) => update('disagreements_only', event.target.checked)} /> Disagreements only</label>
      <label>Human decision<select className="training-select" value={draft.decision ?? ''} onChange={(event) => update('decision', event.target.value as TrainingFilters['decision'])}>
        <option value="">Any decision</option><option value="safe">Safe</option><option value="risky">Risky</option>
      </select></label>
      <FilterSelect label="Risk type" any="Any risk type" value={draft.risk_type} options={names.risk} onChange={(value) => update('risk_type', value)} />
      <label>Severity<select className="training-select" value={draft.severity ?? ''} onChange={(event) => update('severity', event.target.value as TrainingFilters['severity'])}>
        <option value="">Any severity</option>{severities.map((severity) => <option key={severity} value={severity}>{humanize(severity)}</option>)}
      </select></label>
      <FilterSelect label="Repository" any="All repositories" value={draft.repository_id} options={names.repository} onChange={(value) => update('repository_id', value)} />
      <FilterSelect label="Reviewer" any="Any reviewer" value={draft.reviewer_id} options={names.reviewer} onChange={(value) => update('reviewer_id', value)} />
      <fieldset className="training-date-range">
        <legend>Decision date (UTC)</legend>
        <label>From<input type="date" className="training-select" value={draft.from_date ?? ''} onChange={(event) => update('from_date', event.target.value)} /></label>
        <label>Through<input type="date" className="training-select" value={draft.to_date ?? ''} onChange={(event) => update('to_date', event.target.value)} /></label>
      </fieldset>
      {badDates && <p role="alert">The first day must be on or before the last day.</p>}
    </div>
    <SheetFooter className="training-sheet-actions"><Button type="button" variant="ghost" onClick={() => setDraft({})}>Clear all</Button><Button type="submit" disabled={badDates}>Apply filters</Button></SheetFooter>
  </form>
}

function FilterSelect({ label, any, value, options, onChange }: {
  label: string; any: string; value?: string | null; options: Map<string, string>; onChange: (value: string) => void
}) {
  const sorted = [...options].sort(([, first], [, second]) => compareNames(first, second))
  return <label>{label}
    <select className="training-select" value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
      <option value="">{any}</option>
      {value && !options.has(value) && <option value={value}>{label === 'Risk type' ? humanize(value) : `${label} ${value}`}</option>}
      {sorted.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>
}
