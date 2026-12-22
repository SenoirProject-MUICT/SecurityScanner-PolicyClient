import { useEffect, useState } from 'react'

/** The time, refreshed once when `target` passes, so a snoozed card returns on its own. */
export function useNow(target?: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (target === undefined) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(target - Date.now(), 0), 2 ** 31 - 1))
    return () => window.clearTimeout(timer)
  }, [target])
  return now
}
