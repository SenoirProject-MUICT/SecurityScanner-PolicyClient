import { create } from 'zustand'

/** The workspace just moved to Deleted workspaces, held only for the in-app result screen. */
export type JustDeletedWorkspace = {
  workspaceId: string
  name: string
  purgeAfter: string
}

type DeletedWorkspaceResultState = {
  justDeleted: JustDeletedWorkspace | null
  setJustDeleted: (result: JustDeletedWorkspace) => void
  clear: () => void
}

export const useDeletedWorkspaceResultStore = create<DeletedWorkspaceResultState>((set) => ({
  justDeleted: null,
  setJustDeleted: (justDeleted) => set({ justDeleted }),
  clear: () => set({ justDeleted: null }),
}))
