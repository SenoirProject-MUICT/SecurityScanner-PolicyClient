import { useEffect, useState } from 'react'
import { ZentraMarkDrawn } from '@/components/zentra-mark-drawn'
import { BRAND } from '@/constants/brand'

/** Shown for 4s before "Still loading…" appears, so a normal load never shows it. */
const SLOW_TEXT_DELAY_MS = 4000

export function WorkspaceLoading() {
  const [isSlow, setIsSlow] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setIsSlow(true), SLOW_TEXT_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [])

  return <main className="workspace-loading" role="status" aria-live="polite" aria-label={`Loading ${BRAND.name}`}>
    <div className="workspace-loading-stack">
      <ZentraMarkDrawn />
      {isSlow && <span className="workspace-loading-slow">Still loading…</span>}
    </div>
  </main>
}
