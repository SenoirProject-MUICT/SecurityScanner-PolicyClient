import { useEffect } from 'react'
import { useBreadcrumbStore, type BreadcrumbSegment } from '@/stores/breadcrumb-store'

/**
 * A page names its own place in the top bar, because only it knows the repository's name.
 * Pass a trail that is stable between renders (build it from primitives); the trail is cleared on unmount.
 */
export function usePageBreadcrumb(trail: BreadcrumbSegment[] | null) {
  const setTrail = useBreadcrumbStore((state) => state.setTrail)
  const key = trail ? JSON.stringify(trail) : null
  useEffect(() => {
    setTrail(key ? (JSON.parse(key) as BreadcrumbSegment[]) : null)
    return () => setTrail(null)
  }, [key, setTrail])
}
