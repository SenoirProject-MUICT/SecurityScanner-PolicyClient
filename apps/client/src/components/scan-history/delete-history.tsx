import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
  const { t } = useTranslation('reviews')
  // Counted up on every opening, so the dialog starts empty each time.
  const [opening, setOpening] = useState(0)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  return <>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={trigger} type="button" variant="outline" size="icon" className="max-sm:size-11" aria-label={t('scanHistory.delete.moreAria', { name: repository.name })} title={t('scanHistory.delete.more')} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <DropdownMenuItem className="text-[var(--danger-text)] data-highlighted:bg-[var(--danger-surface)] data-highlighted:text-[var(--danger-text)] max-sm:min-h-11" onClick={() => { setOpening((count) => count + 1); setOpen(true) }}>
          <Trash2 aria-hidden="true" />{t('scanHistory.delete.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <DeleteHistoryDialog key={opening} repository={repository} open={open} onClose={() => setOpen(false)} finalFocus={trigger} />
  </>
}

const FAILURE_KEYS = { kept: 'scanHistory.delete.failedKept', unknown: 'scanHistory.delete.failedUnknown' } as const

function DeleteHistoryDialog({ repository, open, onClose, finalFocus }: { repository: DisconnectedRepository; open: boolean; onClose: () => void; finalFocus: RefObject<HTMLButtonElement | null> }) {
  const { t } = useTranslation('reviews')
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
      toast.success(t('scanHistory.delete.deletedToast', { name }))
      // They may have gone elsewhere while waiting: don't pull them back.
      if (page.current.left) return forget()
      page.current.forget = forget
      await navigate(withWorkspaceId('/repositories?view=repositories&show=disconnected', workspaceId))
      return
    }
    setBusy(false)
    if (outcome === 'reconnected') setReconnected(true)
    else setError(typeof outcome === 'string' ? t(FAILURE_KEYS[outcome]) : outcome.refused)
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
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t('scanHistory.delete.reconnectedTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription className="text-left">{t('scanHistory.delete.reconnectedBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction autoFocus className="h-auto min-h-8 whitespace-normal [overflow-wrap:anywhere] max-sm:min-h-11" onClick={close}>{t('scanHistory.delete.openRepo', { name })}</AlertDialogAction>
        </AlertDialogFooter>
      </> : <form className="contents" onSubmit={(event) => void confirm(event)}>
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t('scanHistory.delete.title', { name })}</AlertDialogTitle>
          <AlertDialogDescription className="text-left [overflow-wrap:anywhere]">{t('scanHistory.delete.body', { account: account ?? t('scanHistory.delete.it') })}</AlertDialogDescription>
        </AlertDialogHeader>
        <dl className="gh-outcome">
          <dt>{t('scanHistory.delete.deletedLabel')}</dt>
          <dd>{whatGoes(repository, t)}</dd>
          <dt>{t('scanHistory.delete.staysLabel')}</dt>
          <dd>{t('scanHistory.delete.staysBody')}</dd>
        </dl>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="[overflow-wrap:anywhere]">{t('scanHistory.delete.typeBefore')} <code className="font-mono text-[13px]">{name}</code> {t('scanHistory.delete.typeAfter')}</span>
          <Input ref={nameField} className="max-sm:h-11" value={typed} readOnly={busy} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => setTyped(event.target.value)} />
        </label>
        {error && <p role="alert" className="text-sm text-[var(--danger-text)] [overflow-wrap:anywhere]">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel className="max-sm:h-11" disabled={busy}>{t('securityReviews.common.cancel')}</AlertDialogCancel>
          <Button type="submit" focusableWhenDisabled disabled={!matches || busy} className="bg-(--danger-strong) text-white hover:bg-(--danger-hover) aria-disabled:opacity-50 max-sm:h-11">{busy ? t('scanHistory.delete.deleting') : t('scanHistory.delete.confirm')}</Button>
        </AlertDialogFooter>
      </form>}
    </AlertDialogContent>
  </AlertDialog>
}

/** The counts the history page shows, in a sentence. The repository's scanner settings go with them. */
function whatGoes({ scan_count: scans, review_count: reviews, open_review_count: open }: DisconnectedRepository, t: TFunction<'reviews'>) {
  if (!scans) return t('scanHistory.delete.whatGoesNone')
  const counted = t(scans === 1 ? 'scanHistory.delete.whatGoesScansOne' : 'scanHistory.delete.whatGoesScansOther', { count: scans })
  if (!reviews) return t('scanHistory.delete.whatGoesNoReviews', { counted })
  const reviewed = t(reviews === 1 ? 'scanHistory.delete.whatGoesReviewsOne' : 'scanHistory.delete.whatGoesReviewsOther', { count: reviews })
  const never = !open ? '' : reviews === 1 ? t('scanHistory.delete.neverOne') : t(open === 1 ? 'scanHistory.delete.neverOtherOne' : 'scanHistory.delete.neverOtherMany', { count: open })
  return t('scanHistory.delete.whatGoes', { counted, reviewed, never })
}
