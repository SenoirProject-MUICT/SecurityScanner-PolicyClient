import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import '@/components/settings/settings-button.css'

type SaveBarProps = {
  dirty: boolean
  saving: boolean
  /** True after a save the server confirmed, until the next edit. */
  saved: boolean
  /** The failure to show, already worded for a person. */
  error?: ReactNode
  errorTitle?: string
  onCancel: () => void
  onRetry: () => void
}

/** Save changes, Cancel and the polite status line shared by both notification screens. The enclosing form submits. */
export function SaveBar({ dirty, saving, saved, error, errorTitle, onCancel, onRetry }: SaveBarProps) {
  const { t } = useTranslation('settings')
  const title = errorTitle ?? t('saveBar.errorTitle')
  return <div className="nfs-savebar">
    {error && <Alert variant="destructive" className="nfs-alert">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
      <button type="button" className="settings-button settings-button-secondary settings-button-sm nfs-retry" onClick={onRetry} disabled={saving}>{t('saveBar.retry')}</button>
    </Alert>}
    <div className="nfs-actions">
      <button type="submit" className="settings-button settings-button-primary" disabled={!dirty || saving}>{saving ? t('saveBar.saving') : t('saveBar.saveChanges')}</button>
      <button type="button" className="settings-button settings-button-secondary" disabled={!dirty || saving} onClick={onCancel}>{t('saveBar.cancel')}</button>
      <p role="status" className="nfs-status">{saving ? t('saveBar.saving') : saved && !dirty ? t('saveBar.saved') : ''}</p>
    </div>
  </div>
}
