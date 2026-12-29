import { create } from 'zustand'
import type { UpdateJob } from '@/libs/updates/api'

// Kept for this tab, so the progress screen survives the reload that follows a restart.
const storageKey = 'policy-desk.update-job.v1'
const watchingKey = 'policy-desk.update-watching.v1'

function readStored(key: string): UpdateJob | null {
  try { return JSON.parse(window.sessionStorage.getItem(key) ?? 'null') as UpdateJob | null }
  catch { return null }
}

function writeStored(key: string, job: UpdateJob | null) {
  try {
    if (job) window.sessionStorage.setItem(key, JSON.stringify(job))
    else window.sessionStorage.removeItem(key)
  } catch {
    // Ignore storage errors.
  }
}

export const useUpdateStore = create<{
  job: UpdateJob | null
  watching: UpdateJob | null
  begin: (job: UpdateJob) => void
  watch: (job: UpdateJob) => void
  stopWatching: () => void
  clear: () => void
}>((set) => ({
  job: readStored(storageKey),
  watching: readStored(watchingKey),
  begin: (job) => {
    writeStored(watchingKey, null)
    writeStored(storageKey, job)
    set({ job, watching: null })
  },
  watch: (job) => {
    writeStored(watchingKey, job)
    set({ watching: job })
  },
  stopWatching: () => {
    writeStored(watchingKey, null)
    set({ watching: null })
  },
  clear: () => {
    writeStored(storageKey, null)
    writeStored(watchingKey, null)
    set({ job: null, watching: null })
  },
}))

/** Loads the app again, as the version that is now running. */
export function leaveUpdateScreen(nextUrl?: string) {
  writeStored(storageKey, null)
  writeStored(watchingKey, null)
  if (nextUrl) window.location.assign(nextUrl)
  else window.location.reload()
}
