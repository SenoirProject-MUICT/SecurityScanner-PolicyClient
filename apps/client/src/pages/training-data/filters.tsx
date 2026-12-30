import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DateRangePicker } from '@/components/ui/date-range-picker'
import { isValidEffectiveDate } from '@/libs/policies/effective-dates'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { compareNames } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { TrainingFilters } from '@/libs/training-data/api'
import { ListFilter } from 'lucide-react'
import { filterLabels, humanize, severities, severityLabel, type FilterNames } from './format'

export function TrainingFiltersSheet({ filters, names, optionsFailed, onApply }: {
  filters: TrainingFilters; names: FilterNames; optionsFailed: boolean; onApply: (filters: TrainingFilters) => void
}) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  const isPhone = useIsMobile()
  const active = filterLabels(filters, names).length
  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger render={<Button variant="outline" />}>
      <ListFilter aria-hidden="true" />{t('trainingData.filters.button')}{active > 0 && <span className="training-quiet">{active}</span>}
    </SheetTrigger>
    <SheetContent side={isPhone ? 'bottom' : 'right'} className="training-sheet">
      <SheetHeader>
        <SheetTitle>{t('trainingData.filters.button')}</SheetTitle>
        <SheetDescription className="sr-only">{t('trainingData.filters.description')}</SheetDescription>
      </SheetHeader>
      {open && <FilterForm filters={filters} names={names} optionsFailed={optionsFailed} onApply={(next) => { onApply(next); setOpen(false) }} />}
    </SheetContent>
  </Sheet>
}

function FilterForm({ filters, names, optionsFailed, onApply }: {
  filters: TrainingFilters; names: FilterNames; optionsFailed: boolean; onApply: (filters: TrainingFilters) => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [draft, setDraft] = useState(filters)
  const errorId = useId()
  const invalidDate = [draft.from_date, draft.to_date].some((day) => day && !isValidEffectiveDate(day))
  const reversed = Boolean(draft.from_date && draft.to_date && draft.from_date > draft.to_date)
  const badDates = invalidDate || reversed
  function update<K extends keyof TrainingFilters>(key: K, value: TrainingFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value || undefined }))
  }

  return <form className="training-sheet-form" onSubmit={(event) => {
    event.preventDefault()
    if (!badDates) onApply(draft)
  }}>
    <div className="training-sheet-body training-filter-fields">
      {optionsFailed && <p role="status" className="training-quiet">{t('trainingData.filters.optionsUnavailable')}</p>}
      <label className="training-checkbox"><input type="checkbox" checked={Boolean(draft.disagreements_only)} onChange={(event) => update('disagreements_only', event.target.checked)} /> {t('trainingData.filters.disagreementsOnly')}</label>
      <label>{t('trainingData.filters.humanDecision')}<select className="training-select" value={draft.decision ?? ''} onChange={(event) => update('decision', event.target.value as TrainingFilters['decision'])}>
        <option value="">{t('trainingData.filters.anyDecision')}</option><option value="safe">{t('trainingData.filters.safe')}</option><option value="risky">{t('trainingData.filters.risky')}</option>
      </select></label>
      <FilterSelect label={t('trainingData.filters.riskType')} any={t('trainingData.filters.anyRiskType')} value={draft.risk_type} options={names.risk} onChange={(value) => update('risk_type', value)} />
      <label>{t('trainingData.filters.severity')}<select className="training-select" value={draft.severity ?? ''} onChange={(event) => update('severity', event.target.value as TrainingFilters['severity'])}>
        <option value="">{t('trainingData.filters.anySeverity')}</option>{severities.map((severity) => <option key={severity} value={severity}>{severityLabel(severity)}</option>)}
      </select></label>
      <FilterSelect label={t('trainingData.filters.repository')} any={t('trainingData.filters.allRepositories')} value={draft.repository_id} options={names.repository} onChange={(value) => update('repository_id', value)} />
      <FilterSelect label={t('trainingData.filters.reviewer')} any={t('trainingData.filters.anyReviewer')} value={draft.reviewer_id} options={names.reviewer} onChange={(value) => update('reviewer_id', value)} />
      <fieldset className="training-date-range">
        <legend>{t('trainingData.filters.dateLegend')}</legend>
        <DateRangePicker from={draft.from_date ?? ''} until={draft.to_date ?? ''}
          onChange={(from, until) => setDraft((current) => ({ ...current, from_date: from || undefined, to_date: until || undefined }))}
          dateInputs={{ from: t('trainingData.filters.from'), until: t('trainingData.filters.through') }}
          invalid={badDates} describedBy={badDates ? errorId : undefined} />
        {badDates && <p id={errorId} role="alert">{invalidDate ? t('common:datePicker.invalid') : t('trainingData.filters.badDates')}</p>}
      </fieldset>
    </div>
    <SheetFooter className="training-sheet-actions"><Button type="button" variant="ghost" onClick={() => setDraft({})}>{t('trainingData.filters.clearAll')}</Button><Button type="submit" disabled={badDates}>{t('trainingData.filters.apply')}</Button></SheetFooter>
  </form>
}

function FilterSelect({ label, any, value, options, onChange }: {
  label: string; any: string; value?: string | null; options: Map<string, string>; onChange: (value: string) => void
}) {
  const { t } = useTranslation('settings')
  const sorted = [...options].sort(([, first], [, second]) => compareNames(first, second))
  return <label>{label}
    <select className="training-select" value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
      <option value="">{any}</option>
      {value && !options.has(value) && <option value={value}>{label === t('trainingData.filters.riskType') ? humanize(value) : `${label} ${value}`}</option>}
      {sorted.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>
}
