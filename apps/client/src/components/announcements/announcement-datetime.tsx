import { useState, type KeyboardEvent, type ClipboardEvent, type RefObject } from 'react'
import { CalendarDays } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { formatTime, parseTime } from '@/components/settings-overlay/sections/admin/maintenance-return-time-value'
import { formatMonthDayYear } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { AnnouncementDayTime } from '@/libs/announcements/datetime'

// Digits and at most one colon while typing ("0930", "09:30", "9:"); letters never reach the field.
const timeDraft = /^[0-9]*:?[0-9]*$/

type Props = {
  id: string
  label: string
  value: AnnouncementDayTime
  onChange: (next: AnnouncementDayTime) => void
  invalid?: boolean
  describedBy?: string
  dateRef?: RefObject<HTMLButtonElement | null>
  timeRef?: RefObject<HTMLInputElement | null>
}

/** The date picker and 24-hour time field used for an announcement's start and end. */
export function AnnouncementDateTime({ id, label, value, onChange, invalid, describedBy, dateRef, timeRef }: Props) {
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const dateLabel = formatMonthDayYear(value.day)
  const labelText = `${label} date, ${dateLabel}`

  const calendar = <Calendar
    mode="single"
    required
    selected={value.day}
    defaultMonth={value.day}
    autoFocus
    onSelect={(day) => {
      if (!day) return
      onChange({ ...value, day })
      setOpen(false)
    }}
  />

  const dateButtonProps = {
    ref: dateRef,
    id: `${id}-date`,
    className: 'announcement-input announcement-date-pick',
    'aria-haspopup': 'dialog' as const,
    'aria-invalid': invalid || undefined,
    'aria-describedby': describedBy,
  }

  const timeInput = <input
    ref={timeRef}
    id={`${id}-time`}
    type="text"
    inputMode="numeric"
    maxLength={5}
    placeholder="HH:MM"
    className="announcement-input announcement-time"
    aria-label={`${label} time`}
    aria-invalid={invalid || undefined}
    aria-describedby={describedBy}
    value={value.time}
    onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key.length === 1 && !/^[0-9:]$/.test(event.key)) event.preventDefault()
    }}
    onPaste={(event: ClipboardEvent<HTMLInputElement>) => {
      event.preventDefault()
      const input = event.currentTarget
      const pasted = event.clipboardData.getData('text').trim()
      const start = input.selectionStart ?? input.value.length
      const end = input.selectionEnd ?? start
      const next = input.value.slice(0, start) + pasted + input.value.slice(end)
      if (pasted !== '' && next.length <= 5 && timeDraft.test(next)) onChange({ ...value, time: next })
    }}
    onChange={(event) => {
      if (timeDraft.test(event.target.value)) onChange({ ...value, time: event.target.value })
    }}
    onBlur={() => {
      const parsed = parseTime(value.time)
      if (!parsed) return
      const time = formatTime(parsed.hours, parsed.minutes)
      if (time !== value.time) onChange({ ...value, time })
    }}
  />

  if (isMobile) return <div className="announcement-datetime">
    <button type="button" {...dateButtonProps} aria-expanded={open} aria-label={labelText} onClick={() => setOpen(true)}>
      <CalendarDays aria-hidden="true" /><span>{dateLabel}</span>
    </button>
    {timeInput}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" layer="dialog" className="policy-date-sheet" showCloseButton={false}>
        <SheetHeader className="policy-date-sheet-header">
          <SheetTitle>Choose a date</SheetTitle>
          <SheetDescription className="sr-only">Pick the {label.toLowerCase()} date for this announcement.</SheetDescription>
        </SheetHeader>
        <div className="policy-date-sheet-body">
          {calendar}
          <Button type="button" className="policy-date-done" onClick={() => setOpen(false)}>Done</Button>
        </div>
      </SheetContent>
    </Sheet>
  </div>

  return <div className="announcement-datetime">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button type="button" />} {...dateButtonProps} aria-expanded={open} aria-label={labelText}>
        <CalendarDays aria-hidden="true" /><span>{dateLabel}</span>
      </PopoverTrigger>
      <PopoverContent className="announcement-date-popover" align="start" sideOffset={6}>
        {calendar}
      </PopoverContent>
    </Popover>
    {timeInput}
  </div>
}
