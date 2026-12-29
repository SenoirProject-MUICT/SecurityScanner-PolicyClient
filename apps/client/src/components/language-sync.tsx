import { useEffect, useRef } from 'react'
import { normalizeLanguage, type Language } from '@/libs/i18n/config'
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
  const effective: Language = enabled && normalizeLanguage(preference) === 'th' ? 'th' : 'en'
  const desired = useRef(effective)
  const running = useRef(false)

  useEffect(() => {
    desired.current = effective
    // Loading Thai namespaces is async: after each switch, read the latest target again so a
    // quick Thai → English switch while the first load is in flight still ends on English.
    if (running.current) return
    running.current = true
    void (async () => {
      try {
        while (true) {
          const target = desired.current
          const before = getLanguage()
          if (before === target) break
          try { await setLanguage(target) } catch { break }
          if (getLanguage() === before && before !== target) break
        }
      } finally {
        running.current = false
      }
    })()
  }, [effective])

  return null
}
