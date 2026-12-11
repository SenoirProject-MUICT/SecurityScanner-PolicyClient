import { create } from 'zustand'

type WorkspaceSelectionState = {
  selectedWorkspaceId: string
  enteredWorkspaceId: string
  hasUnsavedChanges: boolean
  accessNotice: string | null
  setHasUnsavedChanges: (hasUnsavedChanges: boolean) => void
  setAccessNotice: (accessNotice: string | null) => void
  selectWorkspace: (workspaceId: string) => void
  enterWorkspace: (workspaceId: string) => void
  leaveWorkspace: () => void
  resetSelection: () => void
}

export const useWorkspaceStore = create<WorkspaceSelectionState>((set) => ({
  selectedWorkspaceId: '',
  enteredWorkspaceId: '',
  hasUnsavedChanges: false,
  accessNotice: null,
  setHasUnsavedChanges: (hasUnsavedChanges) => set({ hasUnsavedChanges }),
  setAccessNotice: (accessNotice) => set({ accessNotice }),
  selectWorkspace: (selectedWorkspaceId) => set({ selectedWorkspaceId }),
  enterWorkspace: (workspaceId) => set({ selectedWorkspaceId: workspaceId, enteredWorkspaceId: workspaceId, accessNotice: null }),
  leaveWorkspace: () => set({ enteredWorkspaceId: '' }),
  resetSelection: () => set({ selectedWorkspaceId: '', enteredWorkspaceId: '' }),
}))
