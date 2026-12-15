import { create } from 'zustand'

export type BreadcrumbSegment = { label: string; to?: string; pending?: boolean }

type BreadcrumbState = {
  trail: BreadcrumbSegment[] | null
  setTrail: (trail: BreadcrumbSegment[] | null) => void
}

/** What the page currently on screen wants after the workspace in the top bar; null means "use the route's title". */
export const useBreadcrumbStore = create<BreadcrumbState>((set) => ({
  trail: null,
  setTrail: (trail) => set({ trail }),
}))
