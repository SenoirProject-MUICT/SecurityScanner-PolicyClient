import { create } from 'zustand'

export const DEFAULT_UPDATING_MESSAGE =
  'It will be back in a few minutes. This page continues by itself.'

export const DEFAULT_UNAVAILABLE_MESSAGE =
  'Ask the person who runs Zentra at your company.'

const MOCK_UPDATING_KEY = 'zentra.mock.platform.updating'

function readInitialMockState(): { active: boolean; unavailable: boolean } {
  if (import.meta.env.VITE_DATA_MODE !== 'mock') return { active: false, unavailable: false }
  try {
    const raw = window.localStorage.getItem(MOCK_UPDATING_KEY)
    if (raw === 'rollback-failed') return { active: true, unavailable: true }
    if (raw === 'true') return { active: true, unavailable: false }
  } catch {
    // Ignore storage access errors.
  }
  return { active: false, unavailable: false }
}

export type UpdatingDetail = {
  message?: string
  unavailable?: boolean
}

export const DEFAULT_SAVED_NOTICE_MESSAGE =
  'Zentra was updated. Save your text, then reload.'

type UpdatingStoreState = {
  active: boolean
  unavailable: boolean
  message: string
  hasSavedNotice: boolean
  noticeMessage: string
  reloadUrl: string | null
  activate: (detail?: UpdatingDetail) => void
  markUnavailable: (message?: string) => void
  finishWithNotice: (message?: string, reloadUrl?: string | null) => void
  dismissNotice: () => void
  clear: () => void
}

const initial = readInitialMockState()

export const useUpdatingStore = create<UpdatingStoreState>((set) => ({
  active: initial.active,
  unavailable: initial.unavailable,
  message: initial.unavailable ? DEFAULT_UNAVAILABLE_MESSAGE : DEFAULT_UPDATING_MESSAGE,
  hasSavedNotice: false,
  noticeMessage: DEFAULT_SAVED_NOTICE_MESSAGE,
  reloadUrl: null,
  activate: (detail) =>
    set((state) => ({
      active: true,
      unavailable: Boolean(detail?.unavailable) || state.unavailable,
      message: detail?.message?.trim()
        || (detail?.unavailable ? DEFAULT_UNAVAILABLE_MESSAGE : DEFAULT_UPDATING_MESSAGE),
      hasSavedNotice: false,
    })),
  markUnavailable: (message) =>
    set({
      active: true,
      unavailable: true,
      message: message?.trim() || DEFAULT_UNAVAILABLE_MESSAGE,
      hasSavedNotice: false,
    }),
  finishWithNotice: (message, reloadUrl = null) =>
    set({
      active: false,
      unavailable: false,
      message: DEFAULT_UPDATING_MESSAGE,
      hasSavedNotice: true,
      noticeMessage: message?.trim() || DEFAULT_SAVED_NOTICE_MESSAGE,
      reloadUrl,
    }),
  dismissNotice: () => set({ hasSavedNotice: false }),
  clear: () =>
    set({
      active: false,
      unavailable: false,
      message: DEFAULT_UPDATING_MESSAGE,
    }),
}))
