import { useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, ListFilter, Search } from 'lucide-react'
import { DateRangePicker } from '@/components/ui/date-range-picker'
import { isValidEffectiveDate } from '@/libs/policies/effective-dates'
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
  const { t } = useTranslation('settings')
  const isPhone = useIsMobile()
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetTrigger render={<Button variant="outline" className="audit-action" />}>
      <ListFilter aria-hidden="true" />{t('auditLog.filters.button')}{active > 0 && <>{' '}<span className="audit-muted">{active}</span></>}
    </SheetTrigger>
    <SheetContent side={isPhone ? 'bottom' : 'right'} className="audit-sheet">
      <SheetHeader>
        <SheetTitle>{t('auditLog.filters.button')}</SheetTitle>
        <SheetDescription className="sr-only">{t('auditLog.filters.description')}</SheetDescription>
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
  const { t } = useTranslation(['settings', 'common'])
  const [draft, setDraft] = useState(filters)
  const [find, setFind] = useState('')
  const [error, setError] = useState<string | null>(null)
  const toRef = useRef<HTMLButtonElement>(null)
  const errorId = useId()
  const set = (next: Partial<AuditFilters>) => setDraft((current) => ({ ...current, ...next }))
  const setDate = (next: Partial<AuditFilters>) => { set(next); setError(null) }
  const needle = find.trim().toLocaleLowerCase()
  const shown = people.filter((person) => person.name.toLocaleLowerCase().includes(needle))

  function submit() {
    if (draft.range !== 'custom') return onApply({ ...draft, from: '', to: '' })
    const found = [draft.from, draft.to].some((day) => day && !isValidEffectiveDate(day))
      ? t('common:datePicker.invalid')
      : rangeError(draft.from, draft.to) && t('common:datePicker.reversed')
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
        <legend>{t('auditLog.filters.when')}</legend>
        <div className="audit-choices">
          {rangeOptions.map((option) => <Choice key={option.value} name="range" checked={draft.range === option.value} onChange={() => setDate({ range: option.value })}>{t(`auditLog.filters.range.${option.value}` as 'auditLog.filters.range.any')}</Choice>)}
        </div>
        {draft.range === 'custom' && <>
          <div className="audit-dates">
            <DateRangePicker from={draft.from} until={draft.to} onChange={(from, to) => setDate({ from, to })}
              dateInputs={{ from: t('auditLog.filters.from'), until: t('auditLog.filters.to') }}
              triggerRef={toRef} invalid={Boolean(error)} describedBy={error ? errorId : undefined} />
          </div>
          {error
            ? <p id={errorId} role="alert" className="audit-date-error"><AlertCircle aria-hidden="true" />{error}</p>
            : <p className="audit-hint">{t('auditLog.filters.bothIncluded')}</p>}
        </>}
      </fieldset>
      <fieldset>
        <legend>{t('auditLog.filters.kind')}</legend>
        <div className="audit-choices">
          <Choice name="category" checked={!draft.category} onChange={() => set({ category: '' })}>{t('auditLog.filters.anyKind')}</Choice>
          {auditCategories.map((item) => <Choice key={item.value} name="category" checked={draft.category === item.value} onChange={() => set({ category: item.value })}>{t(`auditLog.filters.categories.${item.value}` as 'auditLog.filters.categories.policies')}</Choice>)}
        </div>
      </fieldset>
      <fieldset>
        <legend>{t('auditLog.filters.person')}</legend>
        <label className="audit-search audit-find">
          <Search aria-hidden="true" />
          <input type="search" aria-label={t('auditLog.filters.findPerson')} placeholder={t('auditLog.filters.findPerson')} autoComplete="off" value={find}
            onChange={(event) => setFind(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }} />
        </label>
        {peopleFailed && <p role="status" className="audit-hint">{t('auditLog.filters.peopleFailed')}</p>}
        <div className="audit-people">
          <Choice name="person" checked={!draft.actorId} onChange={() => set({ actorId: '' })}>{t('auditLog.filters.anyone')}</Choice>
          {shown.map((person) => <Choice key={person.id} name="person" checked={draft.actorId === person.id} onChange={() => set({ actorId: person.id })}>{person.name}</Choice>)}
        </div>
        <p className="audit-hint">{t('auditLog.filters.includesLeft')}</p>
      </fieldset>
    </div>
    <SheetFooter className="audit-sheet-actions">
      <Button type="button" variant="ghost" className="audit-action" onClick={() => { setDraft({ ...noFilters, q: draft.q }); setError(null) }}>{t('auditLog.filters.clearAll')}</Button>
      <Button type="submit" className="audit-action audit-apply">{t('auditLog.filters.apply')}</Button>
    </SheetFooter>
  </form>
}
