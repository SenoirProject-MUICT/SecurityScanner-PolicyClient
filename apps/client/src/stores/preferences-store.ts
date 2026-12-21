import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { getPreferences, putChecksLabel, type ChecksLabel } from '@/libs/releases/api'

type PreferencesState = {
  checksLabel: ChecksLabel
  /** Whose choice `checksLabel` is, so it never carries over to another person on the same browser. */
  ownerId: string | null
  /** Saves locally at once (so a reload keeps it) and on the person's account in the background. */
  setChecksLabel: (label: ChecksLabel) => void
  /** Adopts the account's saved choice after sign-in. A failed request keeps the local one. */
  load: (userId: string) => Promise<void>
}

// Bumped by every local change; a slower GET that started earlier must not overwrite it.
let changes = 0

/** "Checks" or "Pipeline": the person's naming for pull request checks, kept per user on the backend. */
export const usePreferencesStore = create<PreferencesState>()(persist((set, get) => ({
  checksLabel: 'pipeline',
  ownerId: null,
  setChecksLabel: (checksLabel) => { changes += 1; set({ checksLabel }); void putChecksLabel(checksLabel).catch(() => undefined) },
  load: async (userId) => {
    // Someone else's saved choice is not this person's: start from the default until the server answers.
    if (get().ownerId !== userId) set({ ownerId: userId, checksLabel: 'pipeline' })
    const started = changes
    try {
      const saved = (await getPreferences()).checksLabel
      if (changes === started && get().ownerId === userId) set({ checksLabel: saved })
    } catch { /* keep the local choice */ }
  },
}), { name: 'zentra-preferences', partialize: (state) => ({ checksLabel: state.checksLabel, ownerId: state.ownerId }) }))

export const checksNoun = (label: ChecksLabel) => label === 'pipeline' ? 'Pipeline' : 'Checks'
