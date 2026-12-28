import { useRef } from 'react'
import { CircleAlert, History, Lock } from 'lucide-react'
import { GithubIcon } from '@/components/github-icon'
import { TypeSafeLogo } from '@/components/typesafe-logo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { githubUrl, type ScanAgainMessage } from '@/libs/repositories/scanner'

export function ScanAgainDialog({ open, onClose, onConfirm, finalFocus, headSha, pending, failure, waiting }: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  finalFocus: () => HTMLElement | boolean
  headSha: string
  pending: boolean
  failure?: ScanAgainMessage
  waiting: boolean
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const url = failure?.url && githubUrl(failure.url)

  return <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose() }}>
    <DialogContent initialFocus={cancel} finalFocus={finalFocus} showCloseButton={false} className="max-h-[90dvh] overflow-y-auto p-5 max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-[30rem]">
      <span aria-hidden="true" className="mx-auto h-1 w-9 rounded-full bg-muted-foreground/40 sm:hidden" />
      <DialogHeader className="gap-1">
        <DialogTitle className="text-lg">Scan again?</DialogTitle>
        <DialogDescription>Same commit, <code>{headSha.slice(0, 7)}</code>.</DialogDescription>
      </DialogHeader>
      <ul className="space-y-3 [&>li]:flex [&>li]:items-start [&>li]:gap-2.5 [&>li>svg]:mt-0.5 [&>li>svg]:size-4 [&>li>svg]:shrink-0 [&>li>svg]:text-muted-foreground">
        <li><GithubIcon aria-hidden="true" /><span>Uses GitHub Actions minutes</span></li>
        <li><TypeSafeLogo className="mt-0.5 size-4 shrink-0" /><span>Uses your TypeSafe key, which can cost money</span></li>
        <li><Lock aria-hidden="true" /><span>Merging waits until the scan ends, if this check is required</span></li>
        <li><History aria-hidden="true" /><span>The earlier result stays in the list</span></li>
      </ul>
      {failure && <p role="alert" className="flex items-start gap-2 text-[var(--danger-text)] [overflow-wrap:anywhere]">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>{failure.text}{url && <> <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">{failure.linkText}</a></>}</span>
      </p>}
      <DialogFooter className="flex-row justify-end">
        <DialogClose render={<Button ref={cancel} variant="outline" className="max-sm:min-h-11" />} disabled={pending}>Cancel</DialogClose>
        {!failure?.stop && <Button onClick={onConfirm} className="max-sm:min-h-11" disabled={pending || waiting}>
          {pending ? 'Starting…' : failure ? 'Try again' : 'Scan again'}
        </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
