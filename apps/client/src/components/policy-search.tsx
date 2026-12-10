import { useCallback, useEffect, useRef, useState, type ComponentType, type RefObject } from 'react'

type SearchDialogProps = { open: boolean; onOpenChange: (open: boolean) => void; returnFocusRef: RefObject<HTMLElement | null> }
type SearchDialogComponent = ComponentType<SearchDialogProps>

/**
 * Global policy search and its ⌘K shortcut. The app shell owns it, because the buttons that open it
 * live in the sidebar, which is unmounted while the phone drawer is closed.
 */
export function usePolicySearch() {
  const [open, setOpen] = useState(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const [SearchDialog, setSearchDialog] = useState<SearchDialogComponent | null>(null)

  const preload = useCallback(function preload() {
    void import('./policy-search-dialog').then(({ PolicySearchDialog }) => setSearchDialog(() => PolicySearchDialog))
  }, [])

  /** `returnTo` is for openers that will be gone by the time search closes. */
  const show = useCallback(function show(returnTo?: HTMLElement | null) {
    returnFocusRef.current = returnTo ?? document.activeElement as HTMLElement | null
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

  return { show, preload, dialog: SearchDialog && <SearchDialog open={open} onOpenChange={setOpen} returnFocusRef={returnFocusRef} /> }
}
