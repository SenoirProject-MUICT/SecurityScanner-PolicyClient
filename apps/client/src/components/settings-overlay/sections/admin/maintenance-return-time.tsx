import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('settings')
  return (
    <div className="adm-field-stack">
      <DateTimePicker
        id={id}
        value={value}
        onChange={onChange}
        label={t('admin.returnTime.label')}
        placeholder={t('admin.returnTime.placeholder')}
        dialogTitle={t('admin.returnTime.dialogTitle')}
        clearable
        clearLabel={t('admin.returnTime.clearLabel')}
        invalid={Boolean(error)}
        describedBy={error ? `${id}-error` : `${id}-format`}
        triggerRef={triggerRef}
      />
      <span id={`${id}-format`} className="sr-only">{t('admin.returnTime.formatHint')}</span>
      {error && <p id={`${id}-error`} className="adm-field-error" role="alert">{error}</p>}
    </div>
  )
}
