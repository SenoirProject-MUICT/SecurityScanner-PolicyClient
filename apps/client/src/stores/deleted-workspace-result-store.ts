import { create } from 'zustand'

/** The workspace just moved to Deleted workspaces, held only for the in-app result screen. */
export type JustDeletedWorkspace = {
  /** The account that deleted it: the result never outlives that session or user. */
  userId: string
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
