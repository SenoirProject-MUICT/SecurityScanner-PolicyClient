import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { useTheme } from 'next-themes'
import { Monitor, Moon, Sun } from 'lucide-react'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'
import { useThaiLanguage } from '@/libs/platform/hooks'
import type { ChecksLabel } from '@/libs/releases/api'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'

const themes = [
  { value: 'light', Icon: Sun },
  { value: 'dark', Icon: Moon },
  { value: 'system', Icon: Monitor },
] as const

const names: Array<{ value: ChecksLabel; label: string }> = [{ value: 'pipeline', label: 'Pipeline' }, { value: 'checks', label: 'Checks' }]

const languages = ['en', 'th'] as const

export default function AppearanceSection() {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()
  const label = usePreferencesStore((state) => state.checksLabel)
  const setLabel = usePreferencesStore((state) => state.setChecksLabel)
  const language = usePreferencesStore((state) => state.language)
  const setLanguage = usePreferencesStore((state) => state.setLanguage)
  const thai = useThaiLanguage()
  const group = useId()
    return <>
    <SectionHeader section={sectionById('appearance')} />
    <SettingsSection id="appearance-display" headingLevel="h3" title="Display" description="Pick how Zentra looks on this device.">
      <SettingsRow rowId="theme" label="Theme" help="System follows your device.">
        <div className="so-radio-row" role="radiogroup" aria-label="Theme">
          {themes.map(({ value, Icon }) => <label key={value} className="so-radio-card">
            <input type="radio" name={`${group}-theme`} value={value} checked={(theme ?? 'system') === value} onChange={() => setTheme(value)} />
            <Icon aria-hidden="true" strokeWidth={1.75} />{t(value === 'light' ? 'theme.light' : value === 'dark' ? 'theme.dark' : 'theme.system')}
          </label>)}
        </div>
      </SettingsRow>
      {thai.isFetched && thai.enabled && <SettingsRow rowId="language" label={t('appearance.languageLabel')} help={t('appearance.languageHelp')}>
        <div className="so-segmented" role="radiogroup" aria-label={t('appearance.languageLabel')}>
          {languages.map((value) => <label key={value} className="so-segment">
            <input type="radio" name={`${group}-language`} value={value} checked={language === value} onChange={() => setLanguage(value)} />
            {value === 'en' ? t('language.english') : t('language.thai')}
          </label>)}
        </div>
      </SettingsRow>}
      {thai.isFetched && !thai.enabled && language === 'th' && <p className="so-preview" role="status">{t('appearance.languageOffNote')}</p>}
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
