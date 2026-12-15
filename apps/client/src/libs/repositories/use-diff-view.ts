import { useCallback, useEffect, useState } from 'react'
import { useIsMobile } from '@/libs/hooks/use-mobile'

export type DiffView = 'split' | 'unified'
export const DIFF_VIEW_KEY = 'zentra.diff-view'

function stored(): DiffView | null {
  try {
    const value = window.localStorage.getItem(DIFF_VIEW_KEY)
    return value === 'split' || value === 'unified' ? value : null
  } catch { return null }
}

/** Split on wide screens until the person picks one; the pick is remembered. Phones always get Unified. */
export function useDiffView() {
  const isMobile = useIsMobile()
  const [choice, setChoice] = useState<DiffView | null>(() => stored())
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const onChange = (event: MediaQueryListEvent) => setWide(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  const choose = useCallback((view: DiffView) => {
    setChoice(view)
    try { window.localStorage.setItem(DIFF_VIEW_KEY, view) } catch { /* private mode: the choice lasts for this visit */ }
  }, [])
  const view: DiffView = isMobile ? 'unified' : choice ?? (wide ? 'split' : 'unified')
  return { view, choose, canChoose: !isMobile }
}
