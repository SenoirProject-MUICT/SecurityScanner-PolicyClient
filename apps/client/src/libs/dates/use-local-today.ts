import { useEffect, useState } from 'react'
import { dayStart, localDayKey } from './index'

const MAX_TIMEOUT_MS = 2 ** 31 - 1

function msUntilNextLocalMidnight(now: Date): number {
  const nextMidnight = dayStart(localDayKey(now), 1)
  if (!nextMidnight) return 60_000
  // Add a tiny buffer so Date.now() is guaranteed to be on the new calendar day when it fires.
  return Math.min(Math.max(nextMidnight.getTime() - now.getTime() + 50, 100), MAX_TIMEOUT_MS)
}

/**
 * Current local clock instant, refreshed automatically at local midnight and whenever the
 * window regains focus or becomes visible (covering sleep, DST transitions, and clock changes).
 */
export function useLocalNow(override?: Date): Date {
  const [now, setNow] = useState<Date>(() => new Date())
  const dayKey = localDayKey(override ?? now)

  useEffect(() => {
    if (override) return
    const sync = () => {
      const current = new Date()
      setNow((prev) => (localDayKey(prev) !== localDayKey(current) || prev.getTimezoneOffset() !== current.getTimezoneOffset() ? current : prev))
    }

    const current = new Date()
    // Re-check immediately in case the clock crossed midnight before this effect registered.
    if (localDayKey(current) !== dayKey || current.getTimezoneOffset() !== now.getTimezoneOffset()) {
      const immediate = window.setTimeout(sync, 0)
      return () => window.clearTimeout(immediate)
    }

    const timer = window.setTimeout(sync, msUntilNextLocalMidnight(current))
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') sync()
    }

    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [override, now, dayKey])

  return override ?? now
}
