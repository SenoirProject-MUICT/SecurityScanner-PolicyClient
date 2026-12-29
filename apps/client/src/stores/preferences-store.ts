import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { ApiError } from '@/libs/api/client'
import { queryClient } from '@/libs/api/query-client'
import { platformQueryKeys } from '@/libs/platform/hooks'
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

type LanguageSync = {
  /** Last language the server confirmed for this account. */
  confirmed: LanguagePreference
  /** Latest local selection waiting to be written. */
  desired: LanguagePreference | null
  writing: boolean
  /** Incremented on every selection, to notice a newer one arrived while a PUT was in flight. */
  selection: number
  /** Incremented on every confirmed PUT, to ignore a stale GET that started earlier. */
  confirmedSeq: number
}

const languageSyncs = new Map<string, LanguageSync>()

function languageSyncFor(ownerId: string, confirmed: LanguagePreference): LanguageSync {
  const existing = languageSyncs.get(ownerId)
  if (existing) return existing
  const created: LanguageSync = { confirmed, desired: null, writing: false, selection: 0, confirmedSeq: 0 }
  languageSyncs.set(ownerId, created)
  return created
}

function isThaiTurnedOff(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403
}

/**
 * One language PUT at a time per account, always converging on the latest selection so an
 * older write can never land last. A 403 means the platform owner turned Thai off meanwhile:
 * refresh the flag and fall back to the confirmed preference when nothing newer was selected.
 */
async function drainLanguage(ownerId: string, sync: LanguageSync): Promise<void> {
  if (sync.writing) return
  sync.writing = true
  try {
    while (sync.desired !== null && sync.desired !== sync.confirmed) {
      if (usePreferencesStore.getState().ownerId !== ownerId) break
      const target = sync.desired
      const selection = sync.selection
      let saved
      try {
        saved = await putLanguage(target)
      } catch (error) {
        if (isThaiTurnedOff(error)) {
          void queryClient.invalidateQueries({ queryKey: platformQueryKeys.publicFeatures() })
          if (sync.selection === selection) {
            const restore = sync.confirmed
            sync.desired = restore
            if (usePreferencesStore.getState().ownerId === ownerId) {
              usePreferencesStore.setState({ language: restore })
            }
            break
          }
          continue
        }
        // Terminal failure: drop this pending choice (if nothing newer was selected) so a
        // later successful GET can reconcile the account's saved language again.
        if (sync.selection === selection) sync.desired = null
        break
      }
      const serverLanguage: LanguagePreference = saved?.language === 'th' ? 'th' : saved?.language === 'en' ? 'en' : target
      sync.confirmed = serverLanguage
      sync.confirmedSeq += 1
      if (sync.selection === selection) {
        sync.desired = serverLanguage
        if (usePreferencesStore.getState().ownerId === ownerId) {
          usePreferencesStore.setState({ language: serverLanguage })
        }
      }
    }
  } finally {
    sync.writing = false
  }
}

/** "Checks" or "Pipeline" naming and the interface language, kept per user on the backend. */
export const usePreferencesStore = create<PreferencesState>()(persist((set, get) => ({
  checksLabel: 'pipeline',
  language: 'en',
  ownerId: null,
  setChecksLabel: (checksLabel) => { checksChanges += 1; set({ checksLabel }); void putChecksLabel(checksLabel).catch(() => undefined) },
  setLanguage: (language) => {
    const previous = get().language
    languageChanges += 1
    set({ language })
    const ownerId = get().ownerId
    if (!ownerId) return
    const sync = languageSyncFor(ownerId, previous)
    sync.desired = language
    sync.selection += 1
    void drainLanguage(ownerId, sync)
  },
  load: async (userId) => {
    // Someone else's saved choices are not this person's: start from the defaults until the server answers.
    if (get().ownerId !== userId) set({ ownerId: userId, checksLabel: 'pipeline', language: 'en' })
    const startedChecks = checksChanges
    const startedLanguage = languageChanges
    const syncAtStart = languageSyncs.get(userId)
    const confirmedSeqAtStart = syncAtStart?.confirmedSeq ?? 0
    // If a language write is already in flight, this GET can read the value from before that
    // write. Its language answer is stale; still apply checksLabel below. A terminal failure
    // clears `writing`, so a later successful GET can reconcile the preference.
    const languageBusyAtStart = Boolean(syncAtStart?.writing)
    try {
      const saved = await getPreferences()
      if (get().ownerId !== userId) return
      if (checksChanges === startedChecks) set({ checksLabel: saved.checksLabel })
      const sync = languageSyncs.get(userId)
      const confirmedChanged = (sync?.confirmedSeq ?? 0) !== confirmedSeqAtStart
      // Skip the language part when a write was active at the start, one was confirmed while
      // waiting, or the person chose another language since this GET began.
      if (!languageBusyAtStart && !confirmedChanged && languageChanges === startedLanguage) {
        const serverLanguage: LanguagePreference = saved.language === 'th' ? 'th' : 'en'
        const target = sync ?? languageSyncFor(userId, serverLanguage)
        target.confirmed = serverLanguage
        target.desired = serverLanguage
        set({ language: serverLanguage })
      }
    } catch { /* keep the local choices */ }
  },
}), { name: 'zentra-preferences', partialize: (state) => ({ checksLabel: state.checksLabel, language: state.language, ownerId: state.ownerId }) }))

export const checksNoun = (label: ChecksLabel) => label === 'pipeline' ? 'Pipeline' : 'Checks'
