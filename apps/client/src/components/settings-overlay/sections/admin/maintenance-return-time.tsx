import { useId, useState, type RefObject } from 'react'
import { CalendarDays, ChevronDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatTime, parseTime, type ReturnTimeDraft } from './maintenance-return-time-value'
import './maintenance-return-time.css'

const dateLabel = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
// Digits and at most one colon while typing ("0930", "09:30", "9:"); letters never reach the field.
const timeDraft = /^[0-9]*:?[0-9]*$/

export function MaintenanceReturnTime({
  id, value, error, onChange, dateRef, timeRef,
}: {
  id: string
  value: ReturnTimeDraft
  error?: string
  onChange: (draft: ReturnTimeDraft) => void
  dateRef: RefObject<HTMLButtonElement | null>
  timeRef: RefObject<HTMLInputElement | null>
}) {
  const [open, setOpen] = useState(false)
  const timeId = useId()
  const chosenDate = value.day ? dateLabel.format(value.day) : 'Choose date'

  return (
    <div className="adm-field-stack">
      <div className="maint-return-fields">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            id={id}
            ref={dateRef}
            render={<Button variant="outline" className="maint-return-date" />}
            aria-label={`Back around: ${chosenDate}`}
          >
            <CalendarDays aria-hidden="true" />
            <span>{chosenDate}</span>
            <ChevronDown className="maint-return-chevron size-3.5" aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={6} aria-label="Choose a return date" className="maint-return-calendar">
            <Calendar
              mode="single"
              required
              selected={value.day}
              defaultMonth={value.day}
              autoFocus
              onSelect={(day) => {
                onChange({ ...value, day })
                setOpen(false)
              }}
            />
          </PopoverContent>
        </Popover>
        <label className="sr-only" htmlFor={timeId}>Return time (local)</label>
        <input
          ref={timeRef}
          id={timeId}
          type="text"
          inputMode="numeric"
          className="adm-input maint-return-time"
          placeholder="HH:MM"
          value={value.time}
          maxLength={5}
          disabled={!value.day}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? `${id}-error ${id}-format` : `${id}-format`}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
            if (event.key.length === 1 && !/^[0-9:]$/.test(event.key)) event.preventDefault()
          }}
          onPaste={(event) => {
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
        <span id={`${id}-format`} className="sr-only">Use 24-hour time, for example 0930 for 9:30 AM.</span>
        {value.day && (
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            className="maint-return-clear"
            aria-label="Clear return date and time"
            title="Clear return date and time"
            onClick={() => {
              onChange({ time: '' })
              dateRef.current?.focus()
            }}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      {error && <p id={`${id}-error`} className="adm-field-error" role="alert">{error}</p>}
    </div>
  )
}
