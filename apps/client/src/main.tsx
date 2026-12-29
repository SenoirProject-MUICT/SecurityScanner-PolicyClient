import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './thai-fonts.css'
import { getLanguage, setLanguage } from './libs/i18n'
import { normalizeLanguage } from './libs/i18n/config'
import { queryClient } from './libs/api/query-client'
import { platformQueryKeys } from './libs/platform/hooks'
import { usePreferencesStore } from './stores/preferences-store'
import App from './App.tsx'

// The mock client lets the browser tests switch language the same way the app's picker does:
// save the preference, turn the mock flag on/off, refresh the flag and apply i18next.
if (import.meta.env.VITE_DATA_MODE === 'mock') {
  Object.assign(window, {
    __zentraI18n: {
      setLanguage: async (language: string) => {
        const next = normalizeLanguage(language)
        try {
          const raw = window.localStorage.getItem('zentra.mock.platform.flags')
          const flags = raw ? JSON.parse(raw) as Record<string, unknown> : {}
          window.localStorage.setItem('zentra.mock.platform.flags', JSON.stringify({
            ...(flags && typeof flags === 'object' ? flags : {}),
            thaiLanguage: next === 'th',
          }))
        } catch { /* storage unavailable: the i18n switch itself still works */ }
        let ownerId = usePreferencesStore.getState().ownerId
        try {
          const auth = JSON.parse(window.localStorage.getItem('policy-desk.mock-auth.v1') ?? 'null') as { id?: string } | null
          if (auth?.id) ownerId = auth.id
        } catch { /* no signed-in mock account */ }
        usePreferencesStore.setState(ownerId ? { language: next, ownerId } : { language: next })
        await setLanguage(language)
        await queryClient.invalidateQueries({ queryKey: platformQueryKeys.publicFeatures() })
        // The mount effect could briefly reconcile to English while the flag was refreshing.
        if (getLanguage() !== next) await setLanguage(language)
        return getLanguage()
      },
    },
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
