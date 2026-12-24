import { useCallback, useEffect, useRef, useState } from 'react'

const TIMEOUT_MS = 30_000

/** What was asked for, kept with the answer so it is explained by what was sent, not by what the form says now. */
export type Asked = { endpoint: 'all' | 'list'; enabledOnly: boolean; status: string }

export type Answer = {
  state: 'answer'
  asked: Asked
  /** Counts the calls, so each answer starts folded again. */
  call: number
  status: number
  ms: number
  bytes: number
  body: string
  /** Seconds, and the moment they are over. */
  retryAfter: number
  retryAt: number
}
export type TryReply = { state: 'idle' } | { state: 'sending' } | { state: 'network'; timedOut: boolean } | Answer

const IDLE: TryReply = { state: 'idle' }

/**
 * One call at a time with a key the visitor typed. It is a plain fetch on purpose: the app’s own API
 * client would attach the signed-in session. Nothing here is logged, cached or stored.
 */
export function useTryCall() {
  const [reply, setReply] = useState<TryReply>(IDLE)
  // The last tag of the whole list, kept past later answers so it can be sent again.
  const [etag, setEtag] = useState<string | null>(null)
  const current = useRef<AbortController | null>(null)
  const calls = useRef(0)

  const cancel = useCallback(() => {
    current.current?.abort()
    current.current = null
  }, [])
  const reset = useCallback(() => {
    cancel()
    setReply(IDLE)
  }, [cancel])

  const forgetEtag = useCallback(() => setEtag(null), [])

  const send = useCallback(async ({ url, key, etag, asked }: { url: string; key: string; etag?: string | null; asked: Asked }) => {
    cancel()
    const controller = new AbortController()
    current.current = controller
    let timedOut = false
    const timer = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, TIMEOUT_MS)
    setReply({ state: 'sending' })
    const started = performance.now()

    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${key}`, ...(etag && { 'If-None-Match': etag }) },
        // No cookies, no cache that could answer for the server, and no redirect that could take the key elsewhere.
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      })
      const text = await response.text()
      if (current.current !== controller) return
      const retryAfter = Number(response.headers.get('Retry-After')) || 60
      if (response.status === 200 && asked.endpoint === 'all') setEtag(response.headers.get('ETag'))
      setReply({
        state: 'answer',
        asked,
        call: ++calls.current,
        status: response.status,
        ms: Math.round(performance.now() - started),
        bytes: new TextEncoder().encode(text).length,
        // A server or proxy that repeats the request must not put the key on screen or in a file.
        body: key.length < 8 ? text : text.replaceAll(key, '(your key)'),
        retryAfter,
        retryAt: Date.now() + retryAfter * 1000,
      })
    } catch {
      // The error is not logged: its message may quote the request.
      if (current.current === controller) setReply({ state: 'network', timedOut })
    } finally {
      window.clearTimeout(timer)
    }
  }, [cancel])

  // Leaving the page cancels a call in flight.
  useEffect(() => cancel, [cancel])

  return { reply, etag, send, reset, forgetEtag }
}
