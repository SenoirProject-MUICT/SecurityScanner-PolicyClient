import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ChevronDown, KeyRound, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { JoinWorkspaceForm } from '@/components/workspace/join-workspace-form'
import { useIsMobile } from '@/libs/hooks/use-mobile'

type Props = {
  onCreate: () => void
  onJoin: (code: string) => Promise<unknown>
  onOpenWorkspace: (workspaceId: string) => void
  isMutating: boolean
  autoFocus?: boolean
  /** Lets the empty "Shared with me" view open the join form without the Add workspace button. */
  joinOpen: boolean
  onJoinOpenChange: (open: boolean) => void
}

/** One entry point for new workspaces: a menu and a dialog on desktop, one bottom sheet that swaps steps on a phone. */
export function AddWorkspace({ onCreate, onJoin, onOpenWorkspace, isMutating, autoFocus, joinOpen, onJoinOpenChange }: Props) {
  const { t } = useTranslation()
  const isPhone = useIsMobile()
  const createCopy = t('workspaces.createDesc')
  const joinCopy = t('workspaces.joinDesc')
  return isPhone
    ? <AddWorkspaceSheet onCreate={onCreate} onJoin={onJoin} onOpenWorkspace={onOpenWorkspace} isMutating={isMutating} autoFocus={autoFocus} joinOpen={joinOpen} onJoinOpenChange={onJoinOpenChange} />
    : <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="page" type="button" className="primary-action wsl-add" autoFocus={autoFocus} />}><Plus data-icon="inline-start" />{t('workspaces.addWorkspace')}<ChevronDown className="wsl-add-caret" data-icon="inline-end" aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wsl-add-menu">
          <DropdownMenuItem className="wsl-add-item" onClick={onCreate}><Plus aria-hidden="true" /><span><strong>{t('workspaces.create')}</strong><small>{createCopy}</small></span></DropdownMenuItem>
          <DropdownMenuItem className="wsl-add-item" onClick={() => onJoinOpenChange(true)}><KeyRound aria-hidden="true" /><span><strong>{t('workspaces.joinWithCode')}</strong><small>{joinCopy}</small></span></DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={joinOpen} onOpenChange={(open) => { if (!isMutating) onJoinOpenChange(open) }}>
        <DialogContent className="workspace-join-dialog" showCloseButton={false} initialFocus={() => document.getElementById('workspace-join-code')}>
          <DialogHeader><DialogTitle>{t('workspaces.joinTitle')}</DialogTitle><DialogDescription>{t('workspaces.joinDescription')}</DialogDescription></DialogHeader>
          <JoinWorkspaceForm layout="dialog" onJoin={onJoin} onOpenWorkspace={onOpenWorkspace} onCancel={() => onJoinOpenChange(false)} isMutating={isMutating} />
        </DialogContent>
      </Dialog>
    </>
}

function AddWorkspaceSheet({ onCreate, onJoin, onOpenWorkspace, isMutating, autoFocus, joinOpen, onJoinOpenChange }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<'choose' | 'join'>('choose')
  const visible = open || joinOpen

  function change(next: boolean) {
    if (isMutating && !next) return
    setOpen(next)
    if (!next) { onJoinOpenChange(false); setStep('choose') }
  }

  const joining = step === 'join' || joinOpen
  return <>
    <Button size="page" type="button" className="primary-action wsl-add" autoFocus={autoFocus} aria-haspopup="dialog" onClick={() => { setStep('choose'); setOpen(true) }}><Plus data-icon="inline-start" />{t('workspaces.addWorkspace')}</Button>
    <Sheet open={visible} onOpenChange={change}>
      <SheetContent side="bottom" className="wsl-sheet wsl-add-sheet" showCloseButton={false}>
        <span className="wsl-sheet-grab" aria-hidden="true" data-sheet-grab="" />
        <div key={joining ? 'join' : 'choose'} className="wsl-step">
          {joining ? <>
            <SheetHeader className="wsl-sheet-header wsl-join-header">
              <div className="wsl-join-title"><button type="button" className="wsl-sheet-back" aria-label={t('workspaces.backToAdd')} disabled={isMutating} onClick={() => { onJoinOpenChange(false); setStep('choose'); setOpen(true) }}><ArrowLeft aria-hidden="true" /></button><SheetTitle>{t('workspaces.joinTitle')}</SheetTitle></div>
              <SheetDescription>{t('workspaces.joinDescription')}</SheetDescription>
            </SheetHeader>
            <JoinWorkspaceForm layout="sheet" onJoin={onJoin} onOpenWorkspace={onOpenWorkspace} onCancel={() => change(false)} isMutating={isMutating} />
          </> : <>
            <SheetHeader className="wsl-sheet-header"><SheetTitle>{t('workspaces.addWorkspaceTitle')}</SheetTitle><SheetDescription className="sr-only">{t('workspaces.addWorkspaceDesc')}</SheetDescription></SheetHeader>
            <div className="wsl-sheet-actions">
              <button type="button" className="wsl-sheet-item wsl-add-row" onClick={() => { change(false); onCreate() }}><Plus aria-hidden="true" /><span><strong>{t('workspaces.create')}</strong><small>{t('workspaces.createDesc')}</small></span></button>
              <hr />
              <button type="button" className="wsl-sheet-item wsl-add-row" onClick={() => setStep('join')}><KeyRound aria-hidden="true" /><span><strong>{t('workspaces.joinWithCode')}</strong><small>{t('workspaces.joinDesc')}</small></span></button>
            </div>
          </>}
        </div>
      </SheetContent>
    </Sheet>
  </>
}
