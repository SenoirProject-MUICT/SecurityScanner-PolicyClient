import { useEffect, useState } from 'react'

export type Deadline = { from: number; until: number }

/** Builds a deadline from a wait in seconds. Call it in an event handler (it reads the clock). */
export function deadlineIn(seconds: number): Deadline {
  const from = Date.now()
  return { from, until: from + seconds * 1000 }
}

export function useCountdown(deadline: Deadline | null) {
  const [now, setNow] = useState(deadline?.from ?? 0)
  const [seen, setSeen] = useState(deadline)
  // A new deadline restarts the clock at the moment it was made (adjusting state while rendering).
  if (seen?.until !== deadline?.until) { setSeen(deadline); setNow(deadline?.from ?? 0) }
  const until = deadline?.until ?? null
  useEffect(() => {
    if (until === null) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current >= until) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [until])
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000))
}

/** m:ss */
export function formatCountdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
