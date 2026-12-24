import { useId } from 'react'
import { useTheme } from 'next-themes'
import { Monitor, Moon, Sun } from 'lucide-react'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'
import type { ChecksLabel } from '@/libs/releases/api'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'

const themes = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
] as const

const names: Array<{ value: ChecksLabel; label: string }> = [{ value: 'pipeline', label: 'Pipeline' }, { value: 'checks', label: 'Checks' }]

export default function AppearanceSection() {
  const { theme, setTheme } = useTheme()
  const label = usePreferencesStore((state) => state.checksLabel)
  const setLabel = usePreferencesStore((state) => state.setChecksLabel)
  const group = useId()
  return <>
    <SectionHeader section={sectionById('appearance')} />
    <SettingsSection id="appearance-display" headingLevel="h3" title="Display" description="Pick how Zentra looks on this device.">
      <SettingsRow rowId="theme" label="Theme" help="System follows your device.">
        <div className="so-radio-row" role="radiogroup" aria-label="Theme">
          {themes.map(({ value, label: text, Icon }) => <label key={value} className="so-radio-card">
            <input type="radio" name={`${group}-theme`} value={value} checked={(theme ?? 'system') === value} onChange={() => setTheme(value)} />
            <Icon aria-hidden="true" strokeWidth={1.75} />{text}
          </label>)}
        </div>
      </SettingsRow>
    </SettingsSection>
    <SettingsSection id="appearance-naming" headingLevel="h3" title="Naming" description="Follows you to every device you sign in on.">
      <SettingsRow rowId="checks-label" label="Name for pull request checks" help="Used for the checks section of a pull request.">
        <div className="so-segmented" role="radiogroup" aria-label="Name for pull request checks">
          {names.map((option) => <label key={option.value} className="so-segment">
            <input type="radio" name={`${group}-checks`} value={option.value} checked={label === option.value} onChange={() => setLabel(option.value)} />
            {option.label}
          </label>)}
        </div>
        <p className="so-preview" aria-live="polite">{checksNoun(label)} · 4 passed</p>
      </SettingsRow>
    </SettingsSection>
  </>
}
