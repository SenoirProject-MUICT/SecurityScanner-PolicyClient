import { useEffect, useRef, useState } from 'react'

export type LoadingTiming = {
  delayMs?: number
  minimumVisibleMs?: number
}

/** Keep the indicator mounted across changes to the request's pending state. */
export function useLoadingIndicator(
  pending: boolean,
  { delayMs = 300, minimumVisibleMs = 400 }: LoadingTiming = {},
) {
  const [visible, setVisible] = useState(false)
  const shownAt = useRef<number | null>(null)

  useEffect(() => {
    if (pending === (shownAt.current !== null)) return

    const wait = pending ? delayMs : minimumVisibleMs - (performance.now() - shownAt.current!)
    const timer = window.setTimeout(() => {
      shownAt.current = pending ? performance.now() : null
      setVisible(pending)
    }, Math.max(0, Math.ceil(wait)))

    return () => window.clearTimeout(timer)
  }, [pending, delayMs, minimumVisibleMs])

  return visible
}
