import * as React from 'react'
import { DayPicker } from 'react-day-picker'
import { cn } from 'cn'

export type CalendarProps = React.ComponentProps<typeof DayPicker>

/**
 * The shadcn base date-picker calendar, rendered with react-day-picker and styled with
 * the Zentra tokens. It ships its own class names instead of importing the library's
 * stylesheet, so the calendar follows the app's light and dark surfaces.
 */
export function Calendar({ className, classNames, showOutsideDays = true, ...props }: CalendarProps) {
  return <DayPicker
    showOutsideDays={showOutsideDays}
    className={cn('policy-calendar', className)}
    classNames={{
      root: 'rdp-root',
      months: 'months',
      month: 'month',
      nav: 'nav',
      button_previous: 'button_previous',
      button_next: 'button_next',
      month_caption: 'month_caption',
      caption_label: 'caption_label',
      month_grid: 'month_grid',
      weekdays: 'weekdays',
      weekday: 'weekday',
      weeks: 'weeks',
      week: 'week',
      day: 'day',
      day_button: 'day_button',
      range_start: 'range_start',
      range_middle: 'range_middle',
      range_end: 'range_end',
      selected: 'selected',
      today: 'today',
      outside: 'outside',
      disabled: 'disabled',
      hidden: 'rdp-hidden',
      focused: 'focused',
      ...classNames,
    }}
    {...props}
  />
}
