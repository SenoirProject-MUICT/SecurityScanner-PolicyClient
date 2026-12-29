import { useRef, useState, type FormEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { ApiError } from '@/libs/api/client'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useScanReviewActions } from '@/libs/scan-reviews/hooks'

const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)

export function AddRiskTypeDialog({ open, onOpenChange, returnFocus, onAdded }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where focus goes when the window closes. */
  returnFocus: RefObject<HTMLButtonElement | null>
  onAdded: (key: string) => void
}) {
  const { t } = useTranslation('reviews')
  const isMobile = useIsMobile()
  const { addRiskType } = useScanReviewActions()
  const [name, setName] = useState('')
  const [definition, setDefinition] = useState('')
  const [formError, setFormError] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const saving = addRiskType.isPending

  function close() {
    setConfirmDiscard(false)
    setName('')
    setDefinition('')
    setFormError('')
    onOpenChange(false)
  }

  function requestClose() {
    if (saving) return
    if (name || definition) setConfirmDiscard(true)
    else close()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    const key = slug(name)
    if (!name.trim() || !definition.trim()) return setFormError(t('securityReviews.addRiskType.bothRequired'))
    if (!key) return setFormError(t('securityReviews.addRiskType.nameNeedsLetter'))
    setFormError('')
    const added = name.trim()
    addRiskType.mutate({ key, name: added, definition: definition.trim() }, {
      onSuccess: () => { close(); onAdded(key); toast.success(t('securityReviews.addRiskType.addedToast', { name: added })) },
      onError: (failure) => setFormError(failure instanceof ApiError && failure.status === 409 ? t('securityReviews.addRiskType.duplicate') : failure.message),
    })
  }

  const buttonClass = isMobile ? 'h-11 w-full' : undefined
  const form = <form onSubmit={submit} noValidate className="grid gap-4">
    <div><label htmlFor="risk-name" className="mb-1.5 block text-[length:var(--type-sm)] font-medium">{t('securityReviews.addRiskType.name')}</label><Input ref={nameRef} id="risk-name" className={isMobile ? 'h-11' : undefined} value={name} maxLength={80} readOnly={saving} onChange={(event) => setName(event.target.value)} /></div>
    <div><label htmlFor="risk-definition" className="mb-1.5 block text-[length:var(--type-sm)] font-medium">{t('securityReviews.addRiskType.definition')}</label><Input id="risk-definition" className={isMobile ? 'h-11' : undefined} value={definition} maxLength={240} readOnly={saving} onChange={(event) => setDefinition(event.target.value)} /></div>
    {formError && <p role="alert" className="text-[length:var(--type-sm)] text-[var(--danger-text)] [overflow-wrap:anywhere]">{formError}</p>}
    <div className={isMobile ? 'grid gap-2' : 'flex justify-end gap-2'}>
      {!isMobile && <Button type="button" variant="outline" disabled={saving} onClick={requestClose}>{t('securityReviews.common.cancel')}</Button>}
      <Button type="submit" className={buttonClass} disabled={saving} aria-busy={saving}>{t('securityReviews.addRiskType.submit')}</Button>
      {isMobile && <Button type="button" variant="outline" className={buttonClass} disabled={saving} onClick={requestClose}>{t('securityReviews.common.cancel')}</Button>}
    </div>
  </form>

  const change = (next: boolean) => { if (!next) requestClose() }
  return <>
    {isMobile
      ? <Sheet open={open} onOpenChange={change}>
        <SheetContent side="bottom" showCloseButton={false} initialFocus={nameRef} finalFocus={returnFocus} className="max-h-[92dvh] overflow-y-auto rounded-t-2xl px-5 pb-6">
          <SheetGrab onDismiss={requestClose} />
          <SheetHeader className="px-0 pt-2"><SheetTitle>{t('securityReviews.addRiskType.title')}</SheetTitle><SheetDescription>{t('securityReviews.addRiskType.help')}</SheetDescription></SheetHeader>
          {form}
        </SheetContent>
      </Sheet>
      : <Dialog open={open} onOpenChange={change}>
        <DialogContent showCloseButton={false} initialFocus={nameRef} finalFocus={returnFocus} className="gap-4 p-6 sm:max-w-[520px]">
          <DialogHeader><DialogTitle>{t('securityReviews.addRiskType.title')}</DialogTitle><DialogDescription>{t('securityReviews.addRiskType.help')}</DialogDescription></DialogHeader>
          {form}
        </DialogContent>
      </Dialog>}
    <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{t('securityReviews.addRiskType.discardTitle')}</AlertDialogTitle><AlertDialogDescription>{t('securityReviews.addRiskType.discardBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('securityReviews.addRiskType.keepEditing')}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={close}>{t('securityReviews.addRiskType.discard')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
