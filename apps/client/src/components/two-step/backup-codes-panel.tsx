import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, CheckCircle2, Copy, Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatBackupCodesFile } from '@/libs/two-step/format'
import './two-step.css'

type BackupCodesPanelProps = {
  codes: string[]
  headingStatus?: string
  acknowledged: boolean
  onAcknowledgedChange: (value: boolean) => void
  onDone: () => void
  doneLabel?: string
  checkboxId?: string
}

export function BackupCodesPanel({
  codes,
  headingStatus,
  acknowledged,
  onAcknowledgedChange,
  onDone,
  doneLabel,
  checkboxId = 'mfa-codes-saved',
}: BackupCodesPanelProps) {
  const { t } = useTranslation('settings')
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  async function handleCopy() {
    setCopyFailed(false)
    try {
      await navigator.clipboard.writeText(codes.join('\n'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopyFailed(true)
    }
  }

  function handleDownload() {
    const blob = new Blob([formatBackupCodesFile(codes)], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'zentra-backup-codes.txt'
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="mfa-dialog-body">
      {headingStatus && (
        <span className="mfa-status">
          <CheckCircle2 aria-hidden="true" />
          {headingStatus}
        </span>
      )}
      <p className="mfa-dialog-note">{t('twoStep.backup.saveDescription')}</p>
      <div className="mfa-codes-grid" aria-label={t('twoStep.backup.gridAria')}>
        {codes.map((item) => (
          <span key={item}>{item}</span>
        ))}
      </div>
      <div className="mfa-codes-actions">
        <Button type="button" variant="outline" size="sm" onClick={() => void handleCopy()}>
          {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {copied ? t('twoStep.copied') : t('twoStep.backup.copyCodes')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={handleDownload}>
          <Download data-icon="inline-start" />
          {t('twoStep.backup.downloadTxt')}
        </Button>
      </div>
      {copyFailed && <p className="mfa-dialog-note" role="status">{t('twoStep.copyFallback')}</p>}
      <label className="mfa-check-row" htmlFor={checkboxId}>
        <input
          id={checkboxId}
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => onAcknowledgedChange(event.target.checked)}
        />
        <span>{t('twoStep.backup.savedCheckbox')}</span>
      </label>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
        <Button type="button" className="primary-action" disabled={!acknowledged} onClick={onDone}>
          {doneLabel ?? t('twoStep.done')}
        </Button>
      </div>
    </div>
  )
}
