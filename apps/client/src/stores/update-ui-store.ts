import { create } from 'zustand'

type UpdateDialogName = 'update' | 'history'

/** Which of the two update dialogs is open. The sidebar, Settings and the announcement share them. */
export const useUpdateUiStore = create<{ dialog: UpdateDialogName | null; show: (dialog: UpdateDialogName) => void; close: () => void }>((set) => ({
  dialog: null,
  show: (dialog) => set({ dialog }),
  close: () => set({ dialog: null }),
}))
