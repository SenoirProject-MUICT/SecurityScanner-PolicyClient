import { useCallback } from 'react'
import { useSettingsParam } from '@/components/settings-overlay/use-settings-param'
import type { SectionId } from '@/components/settings-overlay/sections'

/**
 * The one place that opens Settings (the overlay). `opener` is the control to give focus back to
 * when it closes; the menu items that call this unmount, so pass the gear or profile button.
 */
export function useOpenSettings() {
  const { openSettings } = useSettingsParam()
  return useCallback((section?: SectionId, opener?: HTMLElement | null) => openSettings(section, opener ?? null), [openSettings])
}
