import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { getPreferences, putChecksLabel, type ChecksLabel } from '@/libs/releases/api'

type PreferencesState = {
  checksLabel: ChecksLabel
  /** Saves locally at once (so a reload keeps it) and on the person's account in the background. */
  setChecksLabel: (label: ChecksLabel) => void
  /** Adopts the account's saved choice after sign-in. A failed request keeps the local one. */
  load: () => Promise<void>
}

/** "Checks" or "Pipeline": the person's naming for pull request checks, kept per user on the backend. */
export const usePreferencesStore = create<PreferencesState>()(persist((set) => ({
  checksLabel: 'checks',
  setChecksLabel: (checksLabel) => { set({ checksLabel }); void putChecksLabel(checksLabel).catch(() => undefined) },
  load: async () => {
    try { set({ checksLabel: (await getPreferences()).checksLabel }) } catch { /* keep the local choice */ }
  },
}), { name: 'zentra-preferences', partialize: (state) => ({ checksLabel: state.checksLabel }) }))

export const checksNoun = (label: ChecksLabel) => label === 'pipeline' ? 'Pipeline' : 'Checks'
