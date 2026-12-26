import { ApiError } from '@/libs/api/client'

// The end-to-end tests shorten this; loading states still appear, without half a second per call.
const MOCK_LOADING_DELAY_MS = Number(import.meta.env.VITE_MOCK_DELAY_MS || 500)

/**
 * A named request can be held back further by a test, so a late response can be observed in
 * isolation. The value is read from this tab's sessionStorage, never from saved user data.
 */
function requestedDelay(name?: string) {
  if (!name) return 0
  try { return Number(window.sessionStorage.getItem(`mock-delay:${name}`)) || 0 } catch { return 0 }
}

export function simulateMockLoading(name?: string) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, MOCK_LOADING_DELAY_MS + requestedDelay(name)))
}

/** An upload: the same wait as any request, reporting on the way how much has been "sent" (0 to 1). */
export function simulateMockUpload(name: string, onProgress?: (sent: number) => void) {
  const steps = 20
  return new Promise<void>((resolve) => {
    let step = 0
    const timer = window.setInterval(() => {
      step += 1
      onProgress?.(step / steps)
      if (step < steps) return
      window.clearInterval(timer)
      resolve()
    }, (MOCK_LOADING_DELAY_MS + requestedDelay(name)) / steps)
  })
}

/** A test can make a named mock request fail in this tab only (sessionStorage `mock-fail:<name>`), to see an outage. */
export function failMockRequest(name: string) {
  let failing = false
  try { failing = Boolean(window.sessionStorage.getItem(`mock-fail:${name}`)) } catch { /* no storage: nothing to fail */ }
  if (failing) throw new Error('The server is not responding. Try again in a moment.')
}

/** A test can make an upload fail the ways a real one does (sessionStorage `mock-fail:<name>`). */
export function failMockUpload(name: string) {
  const failure = window.sessionStorage.getItem(`mock-fail:${name}`)
  if (failure === 'offline') throw new ApiError('Could not reach Zentra. Check your connection and try again.', 0)
  if (failure === 'busy') throw new ApiError('Zentra is busy with other pictures. Try again in a moment.', 503)
  if (failure === 'too-soon') throw new ApiError('Another picture of yours is still being saved. Try again in a moment.', 429, { retryAfterSeconds: 5 })
}
