import { useCallback, useEffect, useRef, useState, type ComponentType, type RefObject } from 'react'

type SearchDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocusRef: RefObject<HTMLElement | null>
}
type SearchDialogComponent = ComponentType<SearchDialogProps>

/**
 * Global workspace search and its ⌘K / Ctrl+K shortcut. The app shell owns it so the
 * opener in the sidebar drawer can hand focus back cleanly to the top bar search button.
 */
export function useWorkspaceSearch() {
  const [open, setOpen] = useState(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const [SearchDialog, setSearchDialog] = useState<SearchDialogComponent | null>(null)

  const preload = useCallback(function preload() {
    void import('./workspace-search-dialog').then(({ WorkspaceSearchDialog }) => {
      setSearchDialog(() => WorkspaceSearchDialog)
    })
  }, [])

  /** `returnTo` is for openers that unmount before search closes (such as the phone drawer). */
  const show = useCallback(function show(returnTo?: HTMLElement | null) {
    returnFocusRef.current = returnTo ?? (document.activeElement as HTMLElement | null)
    setOpen(true)
    preload()
  }, [preload])

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (open) setOpen(false)
        else show()
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [open, show])

  return {
    show,
    preload,
    dialog: SearchDialog ? <SearchDialog open={open} onOpenChange={setOpen} returnFocusRef={returnFocusRef} /> : null,
  }
}
