import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { getPreferences, putChecksLabel, putLanguage, type ChecksLabel, type LanguagePreference } from '@/libs/releases/api'

type PreferencesState = {
  checksLabel: ChecksLabel
  /** The person's saved language preference, kept even while thaiLanguage is off. */
  language: LanguagePreference
  /** Whose choices these are, so they never carry over to another person on the same browser. */
  ownerId: string | null
  /** Saves locally at once (so a reload keeps it) and on the person's account in the background. */
  setChecksLabel: (label: ChecksLabel) => void
  setLanguage: (language: LanguagePreference) => void
  /** Adopts the account's saved choices after sign-in. A failed request keeps the local ones. */
  load: (userId: string) => Promise<void>
}

// Bumped by local changes; a slower GET that started earlier must not overwrite a changed field.
let checksChanges = 0
let languageChanges = 0

/** "Checks" or "Pipeline" naming and the interface language, kept per user on the backend. */
export const usePreferencesStore = create<PreferencesState>()(persist((set, get) => ({
  checksLabel: 'pipeline',
  language: 'en',
  ownerId: null,
  setChecksLabel: (checksLabel) => { checksChanges += 1; set({ checksLabel }); void putChecksLabel(checksLabel).catch(() => undefined) },
  setLanguage: (language) => { languageChanges += 1; set({ language }); void putLanguage(language).catch(() => undefined) },
  load: async (userId) => {
    // Someone else's saved choices are not this person's: start from the defaults until the server answers.
    if (get().ownerId !== userId) set({ ownerId: userId, checksLabel: 'pipeline', language: 'en' })
    const startedChecks = checksChanges
    const startedLanguage = languageChanges
    try {
      const saved = await getPreferences()
      if (get().ownerId !== userId) return
      const next: { checksLabel?: ChecksLabel; language?: LanguagePreference } = {}
      if (checksChanges === startedChecks) next.checksLabel = saved.checksLabel
      if (languageChanges === startedLanguage) next.language = saved.language === 'th' ? 'th' : 'en'
      if (next.checksLabel !== undefined || next.language !== undefined) set(next)
    } catch { /* keep the local choices */ }
  },
}), { name: 'zentra-preferences', partialize: (state) => ({ checksLabel: state.checksLabel, language: state.language, ownerId: state.ownerId }) }))

export const checksNoun = (label: ChecksLabel) => label === 'pipeline' ? 'Pipeline' : 'Checks'
