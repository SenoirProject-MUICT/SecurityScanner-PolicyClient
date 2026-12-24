import { createContext, useContext } from 'react'

/** Lets a section tell the overlay it holds unsaved edits, so closing or switching can ask first. */
export const SettingsDirtyContext = createContext<(dirty: boolean) => void>(() => undefined)
export const useReportDirty = () => useContext(SettingsDirtyContext)
