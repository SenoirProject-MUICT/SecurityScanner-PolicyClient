import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingsRow } from '@/components/settings/settings-row'
import { useAuthMutations } from '@/libs/auth/hooks'
import '@/components/settings/settings-button.css'

const MAX_NAME_LENGTH = 60

export function NameRow({ savedName, onDirtyChange }: { savedName: string; onDirtyChange: (dirty: boolean) => void }) {
  const { t } = useTranslation('settings')
  const { updateProfile } = useAuthMutations()
  const [state, setState] = useState(() => ({ saved: savedName, value: savedName }))
  const [focused, setFocused] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  // The saved name arrives from the auth store after a successful save (or a switch of account).
  if (state.saved !== savedName) {
    setState({ saved: savedName, value: savedName })
    setSaveError('')
  }

  const trimmed = state.value.trim()
  const dirty = trimmed !== state.saved
  const empty = trimmed === ''
  const inlineError = empty && dirty ? t('accountSettings.nameEmpty') : saveError
  const showCounter = focused || dirty

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!dirty || empty || saving) return
    setSaving(true)
    setSaveError('')
    try {
      await updateProfile(trimmed)
      toast.success(t('accountSettings.nameUpdated'))
    } catch (cause) {
      setSaveError(cause instanceof Error && cause.message ? cause.message : t('accountSettings.nameSaveFailed'))
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Escape' || !dirty) return
    event.preventDefault()
    // Reverts the field only; Settings stays open (a second Escape closes it).
    event.stopPropagation()
    setState((current) => ({ ...current, value: current.saved }))
    setSaveError('')
  }

  return <SettingsRow rowId="name" label={t('accountSettings.nameLabel')} help={t('accountSettings.nameHelp')} htmlFor="account-name">
    <form className="settings-name-form" onSubmit={(event) => void save(event)} noValidate>
      <div className="settings-name-field">
        <Input
          id="account-name"
          name="name"
          className="settings-input"
          autoComplete="name"
          maxLength={MAX_NAME_LENGTH}
          value={state.value}
          aria-invalid={Boolean(inlineError) || undefined}
          aria-describedby={inlineError ? 'account-name-error' : undefined}
          onChange={(event) => { setState((current) => ({ ...current, value: event.target.value })); setSaveError('') }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
        />
        {(inlineError || showCounter) && <div className="settings-name-meta">
          {inlineError
            ? <p id="account-name-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{inlineError}</p>
            : <span />}
          {showCounter && <span className={`settings-name-counter${state.value.length >= MAX_NAME_LENGTH ? ' is-limit' : ''}`} aria-live="off">{state.value.length} / {MAX_NAME_LENGTH}</span>}
        </div>}
      </div>
      <Button
        type="submit"
        className={`settings-button ${dirty && !empty ? 'settings-button-primary' : 'settings-button-secondary'}`}
        disabled={!dirty || empty || saving}
      >
        {saving ? t('accountSettings.saving') : t('accountSettings.save')}
      </Button>
    </form>
  </SettingsRow>
}
