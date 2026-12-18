import { create } from 'zustand'

type SettingsOverlayState = {
  /** The control that opened Settings, so focus can return to it when it closes. */
  opener: HTMLElement | null
  lastSection: string
  setOpener: (opener: HTMLElement | null) => void
  setLastSection: (section: string) => void
}

export const useSettingsOverlayStore = create<SettingsOverlayState>((set) => ({
  opener: null,
  lastSection: 'account',
  setOpener: (opener) => set({ opener }),
  setLastSection: (lastSection) => set({ lastSection }),
}))
