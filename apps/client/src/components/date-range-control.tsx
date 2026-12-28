import { useState } from 'react'
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import {
  CHART_RANGE_PRESETS,
  MAX_RANGE_DAYS,
  addDays,
  chartRangeError,
  dayStart,
  daysInRange,
  formatRangeWords,
  localDayKey,
  pluralDays,
  resolveChartRange,
  shortDay,
  type ChartRangePreset,
  type ChartRangeSelection,
} from '@/libs/dates'
import { useLocalNow } from '@/libs/dates/use-local-today'
import { useMediaQuery } from '@/libs/hooks/use-media-query'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { cn } from '@/libs/utils'
import './date-range-control.css'

export type DateRangeControlProps = {
  /** Active selection (typically read from the page address). */
  value: ChartRangeSelection
  /** Called immediately on quick choice, or when Show is pressed for custom dates. */
  onChange: (next: ChartRangeSelection) => void
  /** Earliest selectable day (`YYYY-MM-DD`), e.g. when the workspace started. */
  minDay?: string
  /** Optional clock override for deterministic tests. */
  now?: Date
  className?: string
  id?: string
}

type DraftMode = null | 'day' | 'range'
type PhoneStep = 'list' | 'cal'

type DraftState = {
  mode: DraftMode
  from: string
  to: string
  phoneStep: PhoneStep
}

const WIDE_DESKTOP_QUERY = '(min-width: 1100px)'
// Passing onSelect keeps react-day-picker controlled by our `selected` prop while onDayClick handles draft updates.
const KEEP_CONTROLLED = () => {}

function createInitialDraft(value: ChartRangeSelection): DraftState {
  if (value.range === 'custom' && value.from && value.to) {
    return {
      mode: value.from === value.to ? 'day' : 'range',
      from: value.from,
      to: value.from === value.to ? '' : value.to,
      phoneStep: 'list',
    }
  }
  return { mode: null, from: '', to: '', phoneStep: 'list' }
}

function monthStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function initialDisplayMonth(targetKey: string, monthCount: number, today: Date, minDay?: string): Date {
  const target = dayStart(targetKey) ?? today
  const wanted = monthCount === 2
    ? new Date(target.getFullYear(), target.getMonth() - 1, 1)
    : monthStart(target)
  const maxLeft = monthCount === 2
    ? new Date(today.getFullYear(), today.getMonth() - 1, 1)
    : monthStart(today)
  const clampedMax = wanted > maxLeft ? maxLeft : wanted
  const minDate = minDay ? dayStart(minDay) : null
  if (!minDate) return clampedMax
  const minMonth = monthStart(minDate)
  return clampedMax < minMonth ? minMonth : clampedMax
}

function CalendarChevron({ orientation }: { orientation?: 'up' | 'down' | 'left' | 'right' }) {
  const Icon = orientation === 'left' ? ChevronLeft : ChevronRight
  return <Icon className="chevron" strokeWidth={1.75} aria-hidden="true" />
}

const CALENDAR_COMPONENTS = { Chevron: CalendarChevron }

function parseDay(key: string): Date | undefined {
  return key ? (dayStart(key) ?? undefined) : undefined
}

/**
 * Shared date control for charts (Overview, Scan trends).
 * Desktop renders a pop-over with quick choices beside the calendar; phone renders a two-step bottom sheet.
 */
export function DateRangeControl({ value, onChange, minDay, now: nowProp, className, id }: DateRangeControlProps) {
  const now = useLocalNow(nowProp)
  const isMobile = useIsMobile()
  const isWide = useMediaQuery(WIDE_DESKTOP_QUERY)
  const [open, setOpen] = useState(false)

  const resolved = resolveChartRange(value, now, minDay)
  const todayKey = localDayKey(now)
  const monthCount = !isMobile && isWide ? 2 : 1

  const trigger = (onClick?: () => void) => (
    <button
      type="button"
      id={id}
      className={cn('date-control-trigger', className)}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onClick}
    >
      <CalendarDays aria-hidden="true" />
      <b>{resolved.label}</b>
      <span>{resolved.sub}</span>
      <ChevronDown className="date-control-chevron" aria-hidden="true" />
    </button>
  )

  const handlePreset = (preset: ChartRangePreset) => {
    onChange({ range: preset, from: '', to: '' })
    setOpen(false)
  }

  const handleApply = (from: string, to: string) => {
    onChange({ range: 'custom', from, to })
    setOpen(false)
  }

  const panelProps = {
    value,
    resolved,
    minDay,
    now,
    todayKey,
    monthCount,
    isMobile,
    onPreset: handlePreset,
    onApply: handleApply,
    onCancel: () => setOpen(false),
  }

  if (isMobile) {
    return (
      <>
        {trigger(() => setOpen(true))}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="bottom" showCloseButton={false} className="date-control-sheet">
            <SheetGrab onDismiss={() => setOpen(false)} />
            {open && <DateRangePanel {...panelProps} />}
          </SheetContent>
        </Sheet>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger()} />
      <PopoverContent
        role="dialog"
        aria-label="Choose dates"
        align="end"
        sideOffset={8}
        className="date-control-popover"
      >
        {open && <DateRangePanel {...panelProps} />}
      </PopoverContent>
    </Popover>
  )
}

type PanelProps = {
  value: ChartRangeSelection
  resolved: ReturnType<typeof resolveChartRange>
  minDay?: string
  now: Date
  todayKey: string
  monthCount: number
  isMobile: boolean
  onPreset: (preset: ChartRangePreset) => void
  onApply: (from: string, to: string) => void
  onCancel: () => void
}

/** Mounted only while open so every open starts fresh from the active URL selection. */
function DateRangePanel({
  value,
  resolved,
  minDay,
  now,
  todayKey,
  monthCount,
  isMobile,
  onPreset,
  onApply,
  onCancel,
}: PanelProps) {
  const [draft, setDraft] = useState<DraftState>(() => createInitialDraft(value))
  const [month, setMonth] = useState<Date>(() => {
    const focusKey = resolved.to <= todayKey ? resolved.to : todayKey
    return initialDisplayMonth(focusKey, monthCount, now, minDay)
  })

  const todayDate = dayStart(todayKey) ?? now
  const minDate = minDay ? (dayStart(minDay) ?? undefined) : undefined
  const activePreset = draft.mode === null ? resolved.range : null

  const customEndKey = draft.mode === 'day' ? draft.from : draft.to
  const customComplete = Boolean(draft.mode && draft.from && customEndKey)
  const customError = customComplete ? chartRangeError(draft.from, customEndKey, { maxDay: todayKey }) : null
  const customDays = customComplete && !customError ? daysInRange(draft.from, customEndKey) : null
  const canApply = customComplete && !customError

  // When picking the end of a range, cap selectable dates to 366 days inclusive in either direction.
  const limitFrom = draft.mode === 'range' && draft.from && !draft.to ? draft.from : null
  const limitMinKey = limitFrom ? addDays(limitFrom, -(MAX_RANGE_DAYS - 1)) : null
  const limitMaxKey = limitFrom ? addDays(limitFrom, MAX_RANGE_DAYS - 1) : null
  const effectiveMaxKey = limitMaxKey && limitMaxKey < todayKey ? limitMaxKey : null

  const disabled: Array<{ before: Date } | { after: Date }> = [{ after: todayDate }]
  if (minDate) disabled.push({ before: minDate })
  if (limitMinKey) {
    const beforeLimit = dayStart(limitMinKey)
    if (beforeLimit) disabled.push({ before: beforeLimit })
  }
  if (limitMaxKey) {
    const afterLimit = dayStart(limitMaxKey)
    if (afterLimit) disabled.push({ after: afterLimit })
  }

  const handleDayClick = (day: Date) => {
    const key = localDayKey(day)
    if (key > todayKey || (minDay && key < minDay)) return
    setDraft((current) => {
      if (current.mode === 'day') {
        return { ...current, from: key, to: '' }
      }
      if (!current.from || current.to || key < current.from || current.mode === null) {
        return { ...current, mode: 'range', from: key, to: '' }
      }
      const err = chartRangeError(current.from, key, { maxDay: todayKey })
      if (err) {
        return { ...current, from: key, to: '' }
      }
      return { ...current, mode: 'range', from: current.from, to: key }
    })
  }

  const selectedFrom = draft.mode ? parseDay(draft.from) : parseDay(resolved.effectiveFrom)
  const selectedTo = draft.mode === 'day'
    ? undefined
    : draft.mode === 'range'
      ? parseDay(draft.to)
      : parseDay(resolved.to)

  const summary = (() => {
    if (!draft.mode) {
      return (
        <>
          <b>{formatRangeWords(resolved.from, resolved.to, now)}</b>{' '}
          <span>{pluralDays(resolved.days)}</span>
        </>
      )
    }
    if (customComplete && customDays !== null) {
      return (
        <>
          <b>{formatRangeWords(draft.from, customEndKey, now)}</b>{' '}
          <span>{pluralDays(customDays)}</span>
        </>
      )
    }
    if (draft.from) {
      return (
        <>
          <b>From {formatRangeWords(draft.from, draft.from, now)}</b>{' '}
          <span>Pick the last day</span>
        </>
      )
    }
    return <span>{draft.mode === 'day' ? 'Pick a day' : 'Pick the first day'}</span>
  })()

  const hintText = effectiveMaxKey
    ? `Your time, ${resolved.zone} · up to 1 year (to ${shortDay(dayStart(effectiveMaxKey)!, now)})`
    : `Your time, ${resolved.zone} · up to 1 year`

  const calendar = draft.mode === 'day' ? (
    <Calendar
      mode="single"
      selected={selectedFrom}
      onSelect={KEEP_CONTROLLED}
      onDayClick={handleDayClick}
      month={month}
      onMonthChange={setMonth}
      numberOfMonths={monthCount}
      weekStartsOn={1}
      showOutsideDays={false}
      today={todayDate}
      startMonth={minDate ? monthStart(minDate) : undefined}
      endMonth={monthStart(todayDate)}
      disabled={disabled}
      components={CALENDAR_COMPONENTS}
      className="date-control-calendar"
    />
  ) : (
    <Calendar
      mode="range"
      selected={selectedFrom ? { from: selectedFrom, to: selectedTo } : undefined}
      onSelect={KEEP_CONTROLLED}
      onDayClick={handleDayClick}
      month={month}
      onMonthChange={setMonth}
      numberOfMonths={monthCount}
      weekStartsOn={1}
      showOutsideDays={false}
      today={todayDate}
      startMonth={minDate ? monthStart(minDate) : undefined}
      endMonth={monthStart(todayDate)}
      disabled={disabled}
      components={CALENDAR_COMPONENTS}
      className="date-control-calendar"
    />
  )

  const chooseMode = (nextMode: 'day' | 'range') => {
    setDraft((current) => ({
      mode: nextMode,
      from: current.mode === nextMode ? current.from : '',
      to: current.mode === nextMode ? current.to : '',
      phoneStep: 'cal',
    }))
  }

  const sheetHeading = draft.phoneStep === 'cal'
    ? (draft.mode === 'day' ? 'One day' : 'From and to')
    : 'Choose dates'

  return (
    <div className={cn('date-control-panel', isMobile && (draft.phoneStep === 'cal' ? 'is-cal' : 'is-list'))}>
      {isMobile && (
        <div className="date-control-sheet-header">
          {draft.phoneStep === 'cal' && (
            <button
              type="button"
              className="date-control-icon-button"
              aria-label="Back"
              onClick={() => setDraft((current) => ({ ...current, phoneStep: 'list' }))}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
          )}
          <SheetTitle className="date-control-sheet-title">{sheetHeading}</SheetTitle>
          <SheetDescription className="sr-only">Pick a quick range or custom dates for charts.</SheetDescription>
          <button
            type="button"
            className="date-control-icon-button date-control-sheet-close"
            aria-label="Close"
            onClick={onCancel}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="date-control-quick" role="group" aria-label="Quick choices">
        <ul>
          {CHART_RANGE_PRESETS.map((preset) => {
            const active = activePreset === preset.value
            const rangeText = formatRangeWords(addDays(todayKey, -preset.daysBack), todayKey, now)
            return (
              <li key={preset.value}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onPreset(preset.value)}
                >
                  {active ? <Check aria-hidden="true" /> : <i aria-hidden="true" />}
                  <span>{preset.label}</span>
                  {isMobile && <small>{rangeText}</small>}
                </button>
              </li>
            )
          })}
        </ul>
        <div className="date-control-divider" role="separator" />
        <ul>
          <li>
            <button
              type="button"
              aria-pressed={draft.mode === 'day'}
              onClick={() => chooseMode('day')}
            >
              {draft.mode === 'day' ? <Check aria-hidden="true" /> : <i aria-hidden="true" />}
              <span>One day</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              aria-pressed={draft.mode === 'range'}
              onClick={() => chooseMode('range')}
            >
              {draft.mode === 'range' ? <Check aria-hidden="true" /> : <i aria-hidden="true" />}
              <span>From and to</span>
            </button>
          </li>
        </ul>
      </div>

      <div className="date-control-main">
        <div className="date-control-calendar-scroll">{calendar}</div>
        <div className="date-control-footer">
          <div className="date-control-summary">
            <p>{summary}</p>
            {customError ? (
              <p role="alert" className="date-control-error">{customError}</p>
            ) : (
              <small>
                <Clock aria-hidden="true" />
                <span>{hintText}</span>
              </small>
            )}
          </div>
          <div className="date-control-actions">
            <Button type="button" variant="outline" className="date-control-action" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              className="date-control-action date-control-show"
              disabled={!canApply}
              onClick={() => {
                if (canApply) onApply(draft.from, customEndKey)
              }}
            >
              Show
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
