import { create } from 'zustand'

export const DEFAULT_MAINTENANCE_MESSAGE =
  'Zentra is down for planned maintenance. Your policies and reviews are safe.'

export type MaintenanceDetail = {
  message?: string
  backAt?: string | null
}

type MaintenanceStoreState = {
  active: boolean
  message: string
  backAt: string | null
  activate: (detail: MaintenanceDetail) => void
  clear: () => void
}

export const useMaintenanceStore = create<MaintenanceStoreState>((set) => ({
  active: false,
  message: DEFAULT_MAINTENANCE_MESSAGE,
  backAt: null,
  activate: (detail) =>
    set({
      active: true,
      message: detail.message?.trim() || DEFAULT_MAINTENANCE_MESSAGE,
      backAt: detail.backAt ?? null,
    }),
  clear: () =>
    set({
      active: false,
      message: DEFAULT_MAINTENANCE_MESSAGE,
      backAt: null,
    }),
}))
