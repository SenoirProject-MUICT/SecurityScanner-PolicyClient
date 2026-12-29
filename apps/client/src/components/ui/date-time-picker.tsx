import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { cn } from '@/libs/utils'
import {
  DEFAULT_PICKER_TIME,
  HOUR_OPTIONS,
  MINUTE_OPTIONS,
  applyDaySelection,
  applyHourSelection,
  applyMinuteSelection,
  applyTimeInput,
  filterTimeDraft,
  formatClockTime,
  formatDateTimeLabel,
  parseClockTime,
  type DateTimeValue,
  type RequiredDateTimeValue,
} from './date-time-picker-value'
import './date-time-picker.css'

export type { DateTimeValue, RequiredDateTimeValue }

type DateTimePickerBaseProps = {
  id?: string
  placeholder?: string
  /** Prefix for the trigger button's accessible name (e.g. "Back around" or "Starts"). */
  label?: string
  /** Accessible title for the desktop popover and mobile bottom sheet. */
  dialogTitle?: string
  /** Default HH:MM applied when picking a date while the time is blank. */
  defaultTime?: string
  minDate?: Date
  maxDate?: Date
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  /** Optional ref attached to the trigger button (for validation focus return). */
  triggerRef?: RefObject<HTMLButtonElement | null>
  /** Sheet layer on phone. Defaults to "dialog" so it stays above modals and Settings. */
  sheetLayer?: 'sheet' | 'dialog'
  className?: string
}

export type DateTimePickerProps =
  | (DateTimePickerBaseProps & {
      /** Required date & time (non-clearable): narrows `value` and `onChange` so `day` is always a `Date`. */
      required: true
      value: RequiredDateTimeValue
      onChange: (value: RequiredDateTimeValue) => void
      clearable?: false
      clearLabel?: never
    })
  | (DateTimePickerBaseProps & {
      required?: false
      value: DateTimeValue
      onChange: (value: DateTimeValue) => void
      /** Show a clear button beside the trigger when a date or time is set. */
      clearable?: boolean
      clearLabel?: string
    })

function CalendarChevron({ orientation }: { orientation?: 'up' | 'down' | 'left' | 'right' }) {
  const Icon = orientation === 'left' ? ChevronLeft : ChevronRight
  return <Icon className="chevron" strokeWidth={1.75} aria-hidden="true" />
}

const CALENDAR_COMPONENTS = { Chevron: CalendarChevron }

function dayOnly(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function moveColumnFocus(event: KeyboardEvent<HTMLButtonElement>, container: HTMLDivElement | null) {
  if (!container) return
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
  const index = buttons.indexOf(event.currentTarget)
  if (index === -1) return

  let next: number
  if (event.key === 'ArrowDown') next = Math.min(buttons.length - 1, index + 1)
  else if (event.key === 'ArrowUp') next = Math.max(0, index - 1)
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = buttons.length - 1
  else return

  event.preventDefault()
  buttons[next]?.focus()
}

function scrollOptionIntoView(container: HTMLDivElement | null, activeValue: string | null) {
  if (!container || !activeValue) return
  const target = container.querySelector<HTMLButtonElement>(`button[data-value="${activeValue}"]`)
  if (!target) return
  container.scrollTop = Math.max(0, target.offsetTop - container.clientHeight / 2 + target.clientHeight / 2)
}

type PanelProps = {
  value: DateTimeValue
  onChange: (value: DateTimeValue) => void
  onClose: () => void
  dialogTitle: string
  defaultTime: string
  minDate?: Date
  maxDate?: Date
  isMobile: boolean
  placeholder: string
}

/** Mounted only while open so scroll-to-selected runs cleanly on every open. */
function DateTimePanel({
  value,
  onChange,
  onClose,
  dialogTitle,
  defaultTime,
  minDate,
  maxDate,
  isMobile,
  placeholder,
}: PanelProps) {
  const timeInputId = useId()
  const timeErrorId = useId()
  const hourColumnRef = useRef<HTMLDivElement>(null)
  const minuteColumnRef = useRef<HTMLDivElement>(null)

  const parsed = parseClockTime(value.time)
  const selectedHour = parsed ? String(parsed.hours).padStart(2, '0') : null
  const selectedMinute = parsed ? String(parsed.minutes).padStart(2, '0') : null
  const timeError = value.time.trim() !== '' && !parsed ? 'Enter a time from 00:00 to 23:59.' : undefined

  // Center the selected hour and minute inside their scroll columns without jumping the outer page.
  useEffect(() => {
    scrollOptionIntoView(hourColumnRef.current, selectedHour)
    scrollOptionIntoView(minuteColumnRef.current, selectedMinute)
    // Intentionally run once on panel open so subsequent clicks don't jerk the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const disabledDates: Array<{ before: Date } | { after: Date }> = []
  if (minDate) disabledDates.push({ before: dayOnly(minDate) })
  if (maxDate) disabledDates.push({ after: dayOnly(maxDate) })

  const summary = formatDateTimeLabel(value, placeholder)

  const handleDone = () => {
    if (parsed) {
      const normalized = formatClockTime(parsed.hours, parsed.minutes)
      if (normalized !== value.time || !value.day) {
        onChange(applyTimeInput(value, normalized, { minDate, maxDate }))
      }
    }
    onClose()
  }

  const body = (
    <div className="dtp-body">
      <div className="dtp-calendar-wrap">
        <Calendar
          mode="single"
          required
          selected={value.day}
          defaultMonth={value.day ?? minDate}
          disabled={disabledDates.length > 0 ? disabledDates : undefined}
          components={CALENDAR_COMPONENTS}
          className="dtp-calendar"
          autoFocus
          onSelect={(day) => {
            onChange(applyDaySelection(value, day, defaultTime))
          }}
        />
      </div>

      <div className="dtp-time-panel">
        <div className="dtp-time-header">
          <label className="dtp-time-label" htmlFor={timeInputId}>Time</label>
          <span className="dtp-time-hint">24-hour</span>
        </div>
        <input
          id={timeInputId}
          type="text"
          inputMode="numeric"
          className="dtp-time-input"
          placeholder="HH:MM"
          value={value.time}
          maxLength={5}
          aria-invalid={Boolean(timeError) || undefined}
          aria-describedby={timeError ? timeErrorId : undefined}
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
            if (pasted !== '' && filterTimeDraft(next)) {
              onChange(applyTimeInput(value, next, { minDate, maxDate }))
            }
          }}
          onChange={(event) => {
            if (filterTimeDraft(event.target.value)) {
              onChange(applyTimeInput(value, event.target.value, { minDate, maxDate }))
            }
          }}
          onBlur={() => {
            if (!parsed) return
            const formatted = formatClockTime(parsed.hours, parsed.minutes)
            if (formatted !== value.time || !value.day) {
              onChange(applyTimeInput(value, formatted, { minDate, maxDate }))
            }
          }}
        />
        {timeError && (
          <p id={timeErrorId} className="dtp-time-error" role="alert">
            {timeError}
          </p>
        )}

        <div className="dtp-columns">
          <div className="dtp-column-wrap">
            <span className="dtp-column-title" aria-hidden="true">Hour</span>
            <div ref={hourColumnRef} className="dtp-column" role="group" aria-label="Hour">
              {HOUR_OPTIONS.map((hour) => {
                const active = selectedHour === hour
                return (
                  <button
                    key={hour}
                    type="button"
                    data-value={hour}
                    className="dtp-option"
                    aria-pressed={active}
                    onKeyDown={(event) => moveColumnFocus(event, hourColumnRef.current)}
                    onClick={() => onChange(applyHourSelection(value, Number(hour), { minDate, maxDate }))}
                  >
                    {hour}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="dtp-column-wrap">
            <span className="dtp-column-title" aria-hidden="true">Min</span>
            <div ref={minuteColumnRef} className="dtp-column" role="group" aria-label="Minute">
              {MINUTE_OPTIONS.map((minute) => {
                const active = selectedMinute === minute
                return (
                  <button
                    key={minute}
                    type="button"
                    data-value={minute}
                    className="dtp-option"
                    aria-pressed={active}
                    onKeyDown={(event) => moveColumnFocus(event, minuteColumnRef.current)}
                    onClick={() => onChange(applyMinuteSelection(value, Number(minute), { defaultTime, minDate, maxDate }))}
                  >
                    {minute}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )

  const footer = (
    <div className="dtp-footer">
      <span className={cn('dtp-summary', !value.day && 'is-empty')}>{summary}</span>
      <Button type="button" size="sm" className="dtp-done" onClick={handleDone}>
        Done
      </Button>
    </div>
  )

  if (isMobile) {
    return (
      <>
        <div className="dtp-sheet-header">
          <SheetTitle className="dtp-sheet-title">{dialogTitle}</SheetTitle>
          <SheetDescription className="sr-only">
            Pick a date and a 24-hour time, then press Done.
          </SheetDescription>
          <button type="button" className="dtp-sheet-close" aria-label="Close" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="dtp-sheet-scroll">{body}</div>
        {footer}
      </>
    )
  }

  return (
    <>
      {body}
      {footer}
    </>
  )
}

/**
 * Shared date & 24-hour time picker.
 * Renders a Popover on desktop and a bottom Sheet on phone (`useIsMobile()`), with a single-day
 * Calendar alongside clickable Hour/Minute columns and a compact 24-hour input for exact minutes.
 */
export function DateTimePicker({
  id,
  value,
  onChange,
  placeholder = 'Choose date & time',
  label,
  dialogTitle = 'Choose date and time',
  required = false,
  clearable = false,
  clearLabel = 'Clear date and time',
  defaultTime = DEFAULT_PICKER_TIME,
  minDate,
  maxDate,
  disabled = false,
  invalid = false,
  describedBy,
  triggerRef,
  sheetLayer = 'dialog',
  className,
}: DateTimePickerProps) {
  const [open, setOpen] = useState(false)
  const localRef = useRef<HTMLButtonElement>(null)
  const isMobile = useIsMobile()

  const activeRef = triggerRef ?? localRef
  const hasValue = Boolean(value.day || value.time)
  const displayLabel = formatDateTimeLabel(value, placeholder)
  const ariaLabel = label ? `${label}: ${displayLabel}` : undefined

  const handlePanelChange = (next: DateTimeValue) => {
    if (required) {
      if (!next.day) return
      ;(onChange as (v: RequiredDateTimeValue) => void)({ day: next.day, time: next.time })
    } else {
      ;(onChange as (v: DateTimeValue) => void)(next)
    }
  }

  const trigger = (
    <button
      ref={activeRef}
      id={id}
      type="button"
      className="dtp-trigger"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
    >
      <CalendarDays className="dtp-trigger-icon" aria-hidden="true" />
      <span className={cn('dtp-trigger-label', !value.day && 'is-placeholder')}>{displayLabel}</span>
      <ChevronDown className="dtp-trigger-chevron" aria-hidden="true" />
    </button>
  )

  const clearButton = !required && clearable && hasValue && !disabled ? (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      className="dtp-clear"
      aria-label={clearLabel}
      title={clearLabel}
      onClick={() => {
        ;(onChange as (v: DateTimeValue) => void)({ time: '' })
        activeRef.current?.focus()
      }}
    >
      <X aria-hidden="true" />
    </Button>
  ) : null

  const panel = open ? (
    <DateTimePanel
      value={value}
      onChange={handlePanelChange}
      onClose={() => setOpen(false)}
      dialogTitle={dialogTitle}
      defaultTime={defaultTime}
      minDate={minDate}
      maxDate={maxDate}
      isMobile={isMobile}
      placeholder={placeholder}
    />
  ) : null

  return (
    <div className={cn('dtp-field', className)}>
      {isMobile ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger render={trigger} />
          <SheetContent
            side="bottom"
            layer={sheetLayer}
            showCloseButton={false}
            aria-label={dialogTitle}
            className="dtp-sheet"
          >
            <SheetGrab onDismiss={() => setOpen(false)} />
            {panel}
          </SheetContent>
        </Sheet>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={trigger} />
          <PopoverContent
            role="dialog"
            aria-label={dialogTitle}
            align="start"
            sideOffset={8}
            className="dtp-popover"
          >
            {panel}
          </PopoverContent>
        </Popover>
      )}
      {clearButton}
    </div>
  )
}
