import { create } from 'zustand'
import type { UpdateJob } from '@/libs/updates/api'

// Kept for this tab, so the progress screen survives the reload that follows a restart.
const storageKey = 'policy-desk.update-job.v1'

function readJob(): UpdateJob | null {
  try { return JSON.parse(window.sessionStorage.getItem(storageKey) ?? 'null') as UpdateJob | null }
  catch { return null }
}

export const useUpdateStore = create<{ job: UpdateJob | null; begin: (job: UpdateJob) => void; clear: () => void }>((set) => ({
  job: readJob(),
  begin: (job) => {
    window.sessionStorage.setItem(storageKey, JSON.stringify(job))
    set({ job })
  },
  clear: () => {
    window.sessionStorage.removeItem(storageKey)
    set({ job: null })
  },
}))

/** Loads the app again, as the version that is now running. */
export function leaveUpdateScreen(nextUrl?: string) {
  window.sessionStorage.removeItem(storageKey)
  if (nextUrl) window.location.assign(nextUrl)
  else window.location.reload()
}
