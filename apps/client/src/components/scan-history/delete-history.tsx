import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { useNavigate } from 'react-router'
import { Ellipsis, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import type { DisconnectedRepository } from '@/libs/disconnected-history/types'
import { useDeleteHistory } from '@/libs/history-deletion/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import '@/components/github/github-connection.css'

/** The owner's menu on a disconnected repository, with the one thing in it. */
export function DeleteHistory({ repository }: { repository: DisconnectedRepository }) {
  // Counted up on every opening, so the dialog starts empty each time.
  const [opening, setOpening] = useState(0)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  return <>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={trigger} type="button" variant="outline" size="icon" className="max-sm:size-11" aria-label={`More actions for ${repository.name}`} title="More actions" />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <DropdownMenuItem className="text-[var(--danger-text)] data-highlighted:bg-[var(--danger-surface)] data-highlighted:text-[var(--danger-text)] max-sm:min-h-11" onClick={() => { setOpening((count) => count + 1); setOpen(true) }}>
          <Trash2 aria-hidden="true" />Delete this history…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <DeleteHistoryDialog key={opening} repository={repository} open={open} onClose={() => setOpen(false)} finalFocus={trigger} />
  </>
}

const failures = {
  kept: 'Couldn’t delete the history. Nothing was removed. Try again.',
  unknown: 'We couldn’t confirm whether the history was deleted. Check your connection, then try again.',
}

function DeleteHistoryDialog({ repository, open, onClose, finalFocus }: { repository: DisconnectedRepository; open: boolean; onClose: () => void; finalFocus: RefObject<HTMLButtonElement | null> }) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const navigate = useNavigate()
  const { remove, refresh, forget } = useDeleteHistory(repository.id)
  const nameField = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [reconnected, setReconnected] = useState(false)
  const [error, setError] = useState('')
  const { name, account_login: account } = repository
  const matches = typed === name
  // What this page showed is forgotten only as the page goes. Any earlier and it redraws as the
  // old-link page first: awaiting navigate() doesn't wait for the next page to be on screen.
  const page = useRef<{ left: boolean; forget?: () => void }>({ left: false })
  useEffect(() => {
    const current = page.current
    current.left = false
    return () => {
      current.left = true
      current.forget?.()
    }
  }, [])

  async function confirm(event: FormEvent) {
    event.preventDefault()
    if (!matches || busy) return
    setBusy(true)
    setError('')
    const outcome = await remove(name)
    if (outcome === 'deleted') {
      toast.success(`History of ${name} deleted`)
      // They may have gone elsewhere while waiting: don't pull them back.
      if (page.current.left) return forget()
      page.current.forget = forget
      await navigate(withWorkspaceId('/repositories?view=repositories&show=disconnected', workspaceId))
      return
    }
    setBusy(false)
    if (outcome === 'reconnected') setReconnected(true)
    else setError(typeof outcome === 'string' ? failures[outcome] : outcome.refused)
  }

  // Once it turns out to be connected, leaving the dialog reads the page again.
  const close = () => {
    onClose()
    if (reconnected) refresh()
  }

  return <AlertDialog open={open} onOpenChange={(next) => { if (!next && !busy) close() }}>
    <AlertDialogContent initialFocus={nameField} finalFocus={finalFocus} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto data-[size=default]:max-w-[500px] data-[size=default]:sm:max-w-[500px]">
      {reconnected ? <>
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{name} is connected again</AlertDialogTitle>
          <AlertDialogDescription className="text-left">Its history is in use, so nothing was deleted. Disconnect it first if you still want to delete the history.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction autoFocus className="h-auto min-h-8 whitespace-normal [overflow-wrap:anywhere] max-sm:min-h-11" onClick={close}>Open {name}</AlertDialogAction>
        </AlertDialogFooter>
      </> : <form className="contents" onSubmit={(event) => void confirm(event)}>
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle className="[overflow-wrap:anywhere]">Delete the history of {name}?</AlertDialogTitle>
          <AlertDialogDescription className="text-left [overflow-wrap:anywhere]">This is permanent. Nobody can bring it back, and connecting {account ?? 'it'} again won’t either.</AlertDialogDescription>
        </AlertDialogHeader>
        <dl className="gh-outcome">
          <dt>Deleted</dt>
          <dd>{whatGoes(repository)}</dd>
          <dt>Stays</dt>
          <dd>Your policies, API keys, notifications and training samples already collected. GitHub isn’t touched.</dd>
        </dl>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="[overflow-wrap:anywhere]">Type <code className="font-mono text-[13px]">{name}</code> to confirm</span>
          <Input ref={nameField} className="max-sm:h-11" value={typed} readOnly={busy} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => setTyped(event.target.value)} />
        </label>
        {error && <p role="alert" className="text-sm text-[var(--danger-text)] [overflow-wrap:anywhere]">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel className="max-sm:h-11" disabled={busy}>Cancel</AlertDialogCancel>
          <Button type="submit" focusableWhenDisabled disabled={!matches || busy} className="bg-(--danger-strong) text-white hover:bg-(--danger-hover) aria-disabled:opacity-50 max-sm:h-11">{busy ? 'Deleting…' : 'Delete history'}</Button>
        </AlertDialogFooter>
      </form>}
    </AlertDialogContent>
  </AlertDialog>
}

/** The counts the history page shows, in a sentence. The repository's scanner settings go with them. */
function whatGoes({ scan_count: scans, review_count: reviews, open_review_count: open }: DisconnectedRepository) {
  const settings = 'Its scanner settings go too.'
  if (!scans) return 'Its scanner settings. Nothing was scanned here.'
  const counted = `${scans} ${scans === 1 ? 'scan with its findings' : 'scans with their findings'}`
  if (!reviews) return `${counted}. ${settings}`
  const reviewed = reviews === 1 ? '1 review with its decision and reason' : `${reviews} reviews with their decisions and reasons`
  const never = !open ? '' : reviews === 1 ? ' It was never decided.' : ` ${open} of them ${open === 1 ? 'was' : 'were'} never decided.`
  return `${counted}, and ${reviewed}.${never} ${settings}`
}
