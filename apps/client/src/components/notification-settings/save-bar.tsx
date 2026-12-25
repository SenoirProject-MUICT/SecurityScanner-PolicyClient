import type { ReactNode } from 'react'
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
export function SaveBar({ dirty, saving, saved, error, errorTitle = 'Couldn’t save your changes', onCancel, onRetry }: SaveBarProps) {
  return <div className="nfs-savebar">
    {error && <Alert variant="destructive" className="nfs-alert">
      <AlertTitle>{errorTitle}</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
      <button type="button" className="settings-button settings-button-secondary settings-button-sm nfs-retry" onClick={onRetry} disabled={saving}>Retry</button>
    </Alert>}
    <div className="nfs-actions">
      <button type="submit" className="settings-button settings-button-primary" disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save changes'}</button>
      <button type="button" className="settings-button settings-button-secondary" disabled={!dirty || saving} onClick={onCancel}>Cancel</button>
      <p role="status" className="nfs-status">{saving ? 'Saving…' : saved && !dirty ? 'Saved' : ''}</p>
    </div>
  </div>
}
