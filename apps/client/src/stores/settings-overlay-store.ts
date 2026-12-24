import { create } from 'zustand'

type SettingsOverlayState = {
  /** The control that opened Settings, so focus can return to it when it closes. */
  opener: HTMLElement | null
  lastSection: string
  /** Set when a /platform/* 403 happens mid-session so the overlay can show the lost-access screen instead of silently redirecting. */
  lostAdminAccess: boolean
  setOpener: (opener: HTMLElement | null) => void
  setLastSection: (section: string) => void
  setLostAdminAccess: (lost: boolean) => void
}

export const useSettingsOverlayStore = create<SettingsOverlayState>((set) => ({
  opener: null,
  lastSection: 'account',
  lostAdminAccess: false,
  setOpener: (opener) => set({ opener }),
  setLastSection: (lastSection) => set({ lastSection }),
  setLostAdminAccess: (lostAdminAccess) => set({ lostAdminAccess }),
}))
