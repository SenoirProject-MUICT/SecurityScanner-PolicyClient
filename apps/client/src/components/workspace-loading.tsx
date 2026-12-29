import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ZentraMarkDrawn } from '@/components/zentra-mark-drawn'
import { BRAND } from '@/constants/brand'

/** Shown for 4s before "Still loading…" appears, so a normal load never shows it. */
const SLOW_TEXT_DELAY_MS = 4000

type WorkspaceLoadingProps = {
  /** Called when the Z is fully drawn, so the router can let the stroke finish before handing over. */
  onSettled?: () => void
  /** Data became ready before the mark appeared: never paint it while exiting. */
  hidden?: boolean
}

export function WorkspaceLoading({ onSettled, hidden = false }: WorkspaceLoadingProps) {
  const { t } = useTranslation()
  const [isSlow, setIsSlow] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setIsSlow(true), SLOW_TEXT_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [])

  return <main className={`workspace-loading${hidden ? ' is-hidden' : ''}`} role="status" aria-live="polite" aria-label={t('common.loadingName', { name: BRAND.name })}>
    <div className="workspace-loading-stack">
      <ZentraMarkDrawn onSettled={onSettled} />
      {isSlow && <span className="workspace-loading-slow">{t('common.stillLoading')}</span>}
    </div>
  </main>
}
