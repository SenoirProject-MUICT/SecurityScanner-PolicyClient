import { useEffect } from 'react'
import { normalizeLanguage } from '@/libs/i18n/config'
import { getLanguage, setLanguage } from '@/libs/i18n'
import { useThaiLanguage } from '@/libs/platform/hooks'
import { usePreferencesStore } from '@/stores/preferences-store'

/**
 * Keeps the interface language in step with the account's preference while the thaiLanguage
 * platform flag is on. When the flag is off (or not known yet) the app is strictly English,
 * but the saved preference stays so Thai returns if the flag is turned back on.
 */
export function LanguageSync() {
  const { enabled } = useThaiLanguage()
  const preference = usePreferencesStore((state) => state.language)
  const effective = enabled && normalizeLanguage(preference) === 'th' ? 'th' : 'en'

  useEffect(() => {
    // English is already the bundled default: skip a redundant language change (and re-render).
    if (getLanguage() === effective) return
    void setLanguage(effective)
  }, [effective])

  return null
}
