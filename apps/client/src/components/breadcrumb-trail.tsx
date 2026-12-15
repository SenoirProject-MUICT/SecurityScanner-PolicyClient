import { useMemo, useState, type ReactNode } from 'react'
import { TrailContext, type BreadcrumbStep } from '@/libs/hooks/page-breadcrumb'

export function BreadcrumbTrailProvider({ children }: { children: ReactNode }) {
  const [trail, setTrail] = useState<BreadcrumbStep[] | null>(null)
  const value = useMemo(() => ({ trail, setTrail }), [trail])
  return <TrailContext.Provider value={value}>{children}</TrailContext.Provider>
}
