import { useTheme } from 'next-themes'
import { Monitor, Moon, Sun } from 'lucide-react'
import { SettingsRow } from '@/components/settings/settings-row'

const choices = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
] as const

/** Light, dark or follow the device. Device-local, applies at once, no save. */
export function AppearanceRow() {
  const { theme, setTheme } = useTheme()
  const current = theme ?? 'system'
  return <SettingsRow label="Theme" help="System follows your device setting.">
    <div className="ws-segmented" role="radiogroup" aria-label="Theme">
      {choices.map(({ value, label, Icon }) => <label key={value} className="ws-segment">
        <input type="radio" name="workspace-theme" value={value} checked={current === value} onChange={() => setTheme(value)} />
        <span><Icon aria-hidden="true" />{label}</span>
      </label>)}
    </div>
  </SettingsRow>
}
