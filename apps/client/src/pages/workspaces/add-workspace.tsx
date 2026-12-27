import { useState } from 'react'
import { ArrowLeft, ChevronDown, KeyRound, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { JoinWorkspaceForm } from '@/components/workspace/join-workspace-form'
import { JOIN_FORM_DESCRIPTION } from '@/constants/workspace-form'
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

const CREATE_COPY = 'Start a new shared space for your team.'
const JOIN_COPY = 'Use a code from a workspace admin.'

/** One entry point for new workspaces: a menu and a dialog on desktop, one bottom sheet that swaps steps on a phone. */
export function AddWorkspace({ onCreate, onJoin, onOpenWorkspace, isMutating, autoFocus, joinOpen, onJoinOpenChange }: Props) {
  const isPhone = useIsMobile()
  return isPhone
    ? <AddWorkspaceSheet onCreate={onCreate} onJoin={onJoin} onOpenWorkspace={onOpenWorkspace} isMutating={isMutating} autoFocus={autoFocus} joinOpen={joinOpen} onJoinOpenChange={onJoinOpenChange} />
    : <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="page" type="button" className="primary-action wsl-add" autoFocus={autoFocus} />}><Plus data-icon="inline-start" />Add workspace<ChevronDown className="wsl-add-caret" data-icon="inline-end" aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wsl-add-menu">
          <DropdownMenuItem className="wsl-add-item" onClick={onCreate}><Plus aria-hidden="true" /><span><strong>Create workspace</strong><small>{CREATE_COPY}</small></span></DropdownMenuItem>
          <DropdownMenuItem className="wsl-add-item" onClick={() => onJoinOpenChange(true)}><KeyRound aria-hidden="true" /><span><strong>Join with code</strong><small>{JOIN_COPY}</small></span></DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={joinOpen} onOpenChange={(open) => { if (!isMutating) onJoinOpenChange(open) }}>
        <DialogContent className="workspace-join-dialog" showCloseButton={false} initialFocus={() => document.getElementById('workspace-join-code')}>
          <DialogHeader><DialogTitle>Join a workspace</DialogTitle><DialogDescription>{JOIN_FORM_DESCRIPTION}</DialogDescription></DialogHeader>
          <JoinWorkspaceForm layout="dialog" onJoin={onJoin} onOpenWorkspace={onOpenWorkspace} onCancel={() => onJoinOpenChange(false)} isMutating={isMutating} />
        </DialogContent>
      </Dialog>
    </>
}

function AddWorkspaceSheet({ onCreate, onJoin, onOpenWorkspace, isMutating, autoFocus, joinOpen, onJoinOpenChange }: Props) {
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
    <Button size="page" type="button" className="primary-action wsl-add" autoFocus={autoFocus} aria-haspopup="dialog" onClick={() => { setStep('choose'); setOpen(true) }}><Plus data-icon="inline-start" />Add workspace</Button>
    <Sheet open={visible} onOpenChange={change}>
      <SheetContent side="bottom" className="wsl-sheet wsl-add-sheet" showCloseButton={false}>
        <span className="wsl-sheet-grab" aria-hidden="true" />
        <div key={joining ? 'join' : 'choose'} className="wsl-step">
          {joining ? <>
            <SheetHeader className="wsl-sheet-header wsl-join-header">
              <div className="wsl-join-title"><button type="button" className="wsl-sheet-back" aria-label="Back to Add a workspace" disabled={isMutating} onClick={() => { onJoinOpenChange(false); setStep('choose'); setOpen(true) }}><ArrowLeft aria-hidden="true" /></button><SheetTitle>Join a workspace</SheetTitle></div>
              <SheetDescription>{JOIN_FORM_DESCRIPTION}</SheetDescription>
            </SheetHeader>
            <JoinWorkspaceForm layout="sheet" onJoin={onJoin} onOpenWorkspace={onOpenWorkspace} onCancel={() => change(false)} isMutating={isMutating} />
          </> : <>
            <SheetHeader className="wsl-sheet-header"><SheetTitle>Add a workspace</SheetTitle><SheetDescription className="sr-only">Create a new workspace or join one with a code.</SheetDescription></SheetHeader>
            <div className="wsl-sheet-actions">
              <button type="button" className="wsl-sheet-item wsl-add-row" onClick={() => { change(false); onCreate() }}><Plus aria-hidden="true" /><span><strong>Create workspace</strong><small>{CREATE_COPY}</small></span></button>
              <hr />
              <button type="button" className="wsl-sheet-item wsl-add-row" onClick={() => setStep('join')}><KeyRound aria-hidden="true" /><span><strong>Join with code</strong><small>{JOIN_COPY}</small></span></button>
            </div>
          </>}
        </div>
      </SheetContent>
    </Sheet>
  </>
}
