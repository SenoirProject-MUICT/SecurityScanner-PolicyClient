import { useTranslation } from 'react-i18next'
import { useTheme } from 'next-themes'
import { Monitor, Moon, Sun } from 'lucide-react'
import { SettingsRow } from '@/components/settings/settings-row'

const choices = [
  { value: 'light', label: 'workspace.appearance.light', Icon: Sun },
  { value: 'dark', label: 'workspace.appearance.dark', Icon: Moon },
  { value: 'system', label: 'workspace.appearance.system', Icon: Monitor },
] as const

/** Light, dark or follow the device. Device-local, applies at once, no save. */
export function AppearanceRow() {
  const { t } = useTranslation('settings')
  const { theme, setTheme } = useTheme()
  const current = theme ?? 'system'
  return <SettingsRow label={t('workspace.appearance.theme')} help={t('workspace.appearance.themeHelp')}>
    <div className="ws-segmented" role="radiogroup" aria-label={t('workspace.appearance.theme')}>
      {choices.map(({ value, label, Icon }) => <label key={value} className="ws-segment">
        <input type="radio" name="workspace-theme" value={value} checked={current === value} onChange={() => setTheme(value)} />
        <span><Icon aria-hidden="true" />{t(label)}</span>
      </label>)}
    </div>
  </SettingsRow>
}
