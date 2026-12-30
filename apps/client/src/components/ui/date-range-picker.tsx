import { useState, type Ref } from 'react'
import type { DateRange } from 'react-day-picker'
import { th } from 'react-day-picker/locale'
import { useTranslation } from 'react-i18next'
import { CalendarDays } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { toDateKey } from '@/libs/policies'
import { daysInRange, isValidEffectiveDate, MAX_EFFECTIVE_YEAR, MIN_EFFECTIVE_YEAR, parseDateKey } from '@/libs/policies/effective-dates'

export function DateRangePicker({ id, from, until, onChange, invalid, describedBy, triggerRef, dateInputs }: {
  id?: string
  from: string
  until: string
  onChange: (from: string, until: string) => void
  invalid?: boolean
  describedBy?: string
  triggerRef?: Ref<HTMLButtonElement>
  /** Filters may have either bound and can be entered directly. */
  dateInputs?: { from: string; until: string }
}) {
  const { t, i18n } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const isMobile = useIsMobile()
  const isThai = i18n.resolvedLanguage === 'th'
  const fromDate = isValidEffectiveDate(from) ? parseDateKey(from) : undefined
  const untilDate = isValidEffectiveDate(until) ? parseDateKey(until) : undefined
  const hasRange = fromDate && untilDate && from <= until
  const selected: DateRange | undefined = fromDate ? { from: fromDate, to: hasRange ? untilDate : undefined } : undefined
  const dayCount = hasRange ? daysInRange(from, until) : null
  const dateFormat = new Intl.DateTimeFormat(isThai ? 'th-TH-u-ca-gregory' : dateInputs ? 'en-GB' : 'en-US', {
    day: 'numeric', month: 'short', year: 'numeric',
  })
  const label = fromDate && untilDate
    ? `${dateFormat.format(fromDate)} – ${dateFormat.format(untilDate)}`
    : fromDate
      ? t(dateInputs ? 'datePicker.fromOnly' : 'datePicker.chooseEnd', { date: dateFormat.format(fromDate) })
      : untilDate
        ? t('datePicker.untilOnly', { date: dateFormat.format(untilDate) })
        : t('datePicker.placeholder')

  function handleSelect(range: DateRange | undefined) {
    if (!range?.from) {
      onChange('', '')
      return
    }
    onChange(toDateKey(range.from), range.to ? toDateKey(range.to) : '')
    if (range.to && !isMobile && !dateInputs) setOpen(false)
  }

  const calendar = <Calendar
    mode="range"
    required
    resetOnSelect
    selected={selected}
    onSelect={handleSelect}
    locale={isThai ? th : undefined}
    numberOfMonths={isMobile ? 1 : 2}
    defaultMonth={fromDate ?? untilDate ?? new Date()}
    startMonth={new Date(MIN_EFFECTIVE_YEAR, 0)}
    endMonth={new Date(MAX_EFFECTIVE_YEAR, 11)}
    disabled={[{ before: new Date(MIN_EFFECTIVE_YEAR, 0, 1) }, { after: new Date(MAX_EFFECTIVE_YEAR, 11, 31) }]}
    autoFocus
  />

  const done = <Button type="button" className={isMobile ? 'policy-date-done' : undefined} onClick={() => setOpen(false)}>{t('datePicker.done')}</Button>
  const footer = <div className="date-picker-footer">
    <Button type="button" variant="ghost" size="sm" disabled={!from && !until} onClick={() => onChange('', '')}>{t('datePicker.clear')}</Button>
    <span className="date-picker-count">{dayCount !== null ? t('datePicker.days', { count: dayCount }) : fromDate && !dateInputs ? t('datePicker.pickEnd') : ''}</span>
    {dateInputs && !isMobile && done}
  </div>
  const fields = dateInputs && <div className="date-picker-fields" onKeyDown={(event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      setOpen(false)
    }
  }}>
    <label>{dateInputs.from}<Input placeholder="YYYY-MM-DD" value={from} onChange={(event) => onChange(event.target.value, until)} /></label>
    <label>{dateInputs.until}<Input placeholder="YYYY-MM-DD" value={until} onChange={(event) => onChange(from, event.target.value)} /></label>
  </div>

  const trigger = <button
    ref={triggerRef}
    type="button"
    id={id}
    className="date-range-trigger"
    aria-haspopup="dialog"
    aria-invalid={invalid || undefined}
    aria-describedby={describedBy}
  >
    <CalendarDays aria-hidden="true" />
    <span className={fromDate || untilDate ? undefined : 'date-range-placeholder'}>{label}</span>
  </button>

  if (isMobile) return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger render={trigger} />
    <SheetContent side="bottom" layer="dialog" className="policy-date-sheet" showCloseButton={false}>
      <SheetHeader className="policy-date-sheet-header">
        <SheetTitle>{t('datePicker.title')}</SheetTitle>
        <SheetDescription className={dateInputs ? 'sr-only' : undefined}>{t(dateInputs ? 'datePicker.filterDescription' : 'datePicker.policyDescription')}</SheetDescription>
      </SheetHeader>
      <div className="policy-date-sheet-body">
        {calendar}
        {fields}
        {footer}
        {done}
      </div>
    </SheetContent>
  </Sheet>

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={trigger} />
    <PopoverContent className="date-range-popover" align="start" sideOffset={8}>
      <PopoverTitle className="sr-only">{t('datePicker.title')}</PopoverTitle>
      {calendar}
      {fields}
      {footer}
    </PopoverContent>
  </Popover>
}
