import type { RefObject } from 'react'
import { DateTimePicker } from '@/components/ui/date-time-picker'
import type { ReturnTimeDraft } from './maintenance-return-time-value'

export function MaintenanceReturnTime({
  id, value, error, onChange, triggerRef,
}: {
  id: string
  value: ReturnTimeDraft
  error?: string
  onChange: (draft: ReturnTimeDraft) => void
  triggerRef: RefObject<HTMLButtonElement | null>
}) {
  return (
    <div className="adm-field-stack">
      <DateTimePicker
        id={id}
        value={value}
        onChange={onChange}
        label="Back around"
        placeholder="Choose date & time"
        dialogTitle="Choose date and time"
        clearable
        clearLabel="Clear return date and time"
        invalid={Boolean(error)}
        describedBy={error ? `${id}-error` : `${id}-format`}
        triggerRef={triggerRef}
      />
      <span id={`${id}-format`} className="sr-only">Use 24-hour time, for example 0930 for 9:30 AM.</span>
      {error && <p id={`${id}-error`} className="adm-field-error" role="alert">{error}</p>}
    </div>
  )
}
