import { useState } from 'react'
import type { DateRange } from 'react-day-picker'
import { CalendarDays } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { toDateKey } from '@/libs/policies'
import { daysInRange, formatDateKey, MAX_EFFECTIVE_YEAR, MIN_EFFECTIVE_YEAR, parseDateKey } from '@/libs/policies/effective-dates'

export function DateRangePicker({ id, from, until, onChange, invalid, describedBy }: {
  id?: string
  from: string
  until: string
  onChange: (from: string, until: string) => void
  invalid?: boolean
  describedBy?: string
}) {
  const [open, setOpen] = useState(false)
  const isMobile = useIsMobile()
  const fromDate = parseDateKey(from)
  const untilDate = parseDateKey(until)
  const selected: DateRange | undefined = fromDate ? { from: fromDate, to: untilDate } : undefined
  const dayCount = fromDate && untilDate ? daysInRange(from, until) : null

  const label = fromDate && untilDate
    ? `${formatDateKey(from)} – ${formatDateKey(until)}`
    : fromDate
      ? `${formatDateKey(from)} – choose end date`
      : 'Choose start and end dates'

  function handleSelect(range: DateRange | undefined) {
    if (!range?.from) {
      onChange('', '')
      return
    }
    onChange(toDateKey(range.from), range.to ? toDateKey(range.to) : '')
    // Desktop closes once the end is picked; the phone sheet waits for Done.
    if (range.to && !isMobile) setOpen(false)
  }

  const calendar = <Calendar
    mode="range"
    required
    resetOnSelect
    selected={selected}
    onSelect={handleSelect}
    numberOfMonths={isMobile ? 1 : 2}
    defaultMonth={fromDate ?? new Date()}
    startMonth={new Date(MIN_EFFECTIVE_YEAR, 0)}
    endMonth={new Date(MAX_EFFECTIVE_YEAR, 11)}
    disabled={[{ before: new Date(MIN_EFFECTIVE_YEAR, 0, 1) }, { after: new Date(MAX_EFFECTIVE_YEAR, 11, 31) }]}
    autoFocus
  />

  const footer = <div className="date-picker-footer">
    <Button type="button" variant="ghost" size="sm" disabled={!fromDate && !untilDate} onClick={() => onChange('', '')}>Clear</Button>
    <span className="date-picker-count">{dayCount !== null ? `${dayCount} ${dayCount === 1 ? 'day' : 'days'}` : fromDate ? 'Pick an end date' : ''}</span>
  </div>

  const trigger = (onClick?: () => void) => <button
    type="button"
    id={id}
    className="date-range-trigger"
    aria-haspopup="dialog"
    aria-invalid={invalid || undefined}
    aria-describedby={describedBy}
    onClick={onClick}
  >
    <CalendarDays aria-hidden="true" />
    <span className={fromDate ? undefined : 'date-range-placeholder'}>{label}</span>
  </button>

  if (isMobile) return <>
    {trigger(() => setOpen(true))}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" layer="dialog" className="policy-date-sheet" showCloseButton={false}>
        <SheetHeader className="policy-date-sheet-header">
          <SheetTitle>Choose dates</SheetTitle>
          <SheetDescription>Pick a start and end date for this policy.</SheetDescription>
        </SheetHeader>
        <div className="policy-date-sheet-body">
          {calendar}
          {footer}
          <Button type="button" className="policy-date-done" onClick={() => setOpen(false)}>Done</Button>
        </div>
      </SheetContent>
    </Sheet>
  </>

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={trigger()} />
    <PopoverContent className="date-range-popover" align="start" sideOffset={8}>
      {calendar}
      {footer}
    </PopoverContent>
  </Popover>
}
