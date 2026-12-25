import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import './admin.css'
import '@/components/settings/settings-button.css'

type AdminSaveBarProps = {
  dirtyCount: number
  saving: boolean
  savedMessage: string | null
  conflict: boolean
  errorMessage: string | null
  onDiscard: () => void
  onSave: () => void
  onReload: () => void
}

/** Sticky save bar for numeric administration settings (dirty count, saving, saved, 409 conflict). */
export function AdminSaveBar({
  dirtyCount,
  saving,
  savedMessage,
  conflict,
  errorMessage,
  onDiscard,
  onSave,
  onReload,
}: AdminSaveBarProps) {
  const visible = dirtyCount > 0 || saving || Boolean(savedMessage) || conflict || Boolean(errorMessage)
  if (!visible) return <p className="sr-only" role="status" aria-live="polite" />

  if (conflict) {
    return (
      <div className="adm-savebar" role="alert">
        <span className="adm-dtext">These limits changed in another session.</span>
        <span className="adm-savebar-actions">
          <Button type="button" variant="outline" size="sm" onClick={onReload}>Reload limits</Button>
        </span>
      </div>
    )
  }

  if (savedMessage && dirtyCount === 0 && !saving && !errorMessage) {
    return (
      <div className="adm-savebar is-ok" role="status" aria-live="polite">
        <Check className="adm-savebar-icon" aria-hidden="true" strokeWidth={2} />
        <span>{savedMessage}</span>
      </div>
    )
  }

  return (
    <div className="adm-savebar">
      {errorMessage ? (
        <span className="adm-dtext" role="alert">{errorMessage}</span>
      ) : (
        <span role="status" aria-live="polite">
          {saving ? 'Saving…' : `${dirtyCount} ${dirtyCount === 1 ? 'unsaved change' : 'unsaved changes'}`}
        </span>
      )}
      <span className="adm-savebar-actions">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onDiscard}>
          Discard
        </Button>
        <Button
          type="button"
          size="sm"
          className="settings-button settings-button-primary settings-button-sm"
          disabled={saving}
          onClick={onSave}
        >
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </span>
    </div>
  )
}
