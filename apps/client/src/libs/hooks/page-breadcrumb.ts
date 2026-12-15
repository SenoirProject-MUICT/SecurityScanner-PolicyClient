import { createContext, useContext, useEffect } from 'react'

/** One step after the workspace name. A step without `to` is the current page. */
export type BreadcrumbStep = { label: string; to?: string; pending?: boolean }

export type TrailContextValue = { trail: BreadcrumbStep[] | null; setTrail: (trail: BreadcrumbStep[] | null) => void }
export const TrailContext = createContext<TrailContextValue>({ trail: null, setTrail: () => undefined })

export function useBreadcrumbTrail() { return useContext(TrailContext).trail }

/** Replaces the shell's route title with a trail, such as `Policies › {policy name}`. */
export function usePageBreadcrumb(steps: BreadcrumbStep[]) {
  const { setTrail } = useContext(TrailContext)
  const key = JSON.stringify(steps)
  useEffect(() => { setTrail(JSON.parse(key) as BreadcrumbStep[]); return () => setTrail(null) }, [key, setTrail])
}
