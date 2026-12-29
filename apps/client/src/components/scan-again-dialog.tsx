import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('reviews')
  const cancel = useRef<HTMLButtonElement>(null)
  const url = failure?.url && githubUrl(failure.url)

  return <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose() }}>
    <DialogContent initialFocus={cancel} finalFocus={finalFocus} showCloseButton={false} className="max-h-[90dvh] overflow-y-auto p-5 max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-[30rem]">
      <span aria-hidden="true" className="mx-auto h-1 w-9 rounded-full bg-muted-foreground/40 sm:hidden" />
      <DialogHeader className="gap-1">
        <DialogTitle className="text-lg">{t('pullRequests.scanAgainDialog.title')}</DialogTitle>
        <DialogDescription>{t('pullRequests.scanAgainDialog.sameCommitBefore')}<code>{headSha.slice(0, 7)}</code>{t('pullRequests.scanAgainDialog.sameCommitAfter')}</DialogDescription>
      </DialogHeader>
      <ul className="space-y-3 [&>li]:flex [&>li]:items-start [&>li]:gap-2.5 [&>li>svg]:mt-0.5 [&>li>svg]:size-4 [&>li>svg]:shrink-0 [&>li>svg]:text-muted-foreground">
        <li><GithubIcon aria-hidden="true" /><span>{t('pullRequests.scanAgainDialog.actionsMinutes')}</span></li>
        <li><TypeSafeLogo className="mt-0.5 size-4 shrink-0" /><span>{t('pullRequests.scanAgainDialog.typesafeKey')}</span></li>
        <li><Lock aria-hidden="true" /><span>{t('pullRequests.scanAgainDialog.mergingWaits')}</span></li>
        <li><History aria-hidden="true" /><span>{t('pullRequests.scanAgainDialog.earlierStays')}</span></li>
      </ul>
      {failure && <p role="alert" className="flex items-start gap-2 text-[var(--danger-text)] [overflow-wrap:anywhere]">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>{failure.text}{url && <> <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">{failure.linkText}</a></>}</span>
      </p>}
      <DialogFooter className="flex-row justify-end">
        <DialogClose render={<Button ref={cancel} variant="outline" className="max-sm:min-h-11" />} disabled={pending}>{t('pullRequests.common.cancel')}</DialogClose>
        {!failure?.stop && <Button onClick={onConfirm} className="max-sm:min-h-11" disabled={pending || waiting}>
          {pending ? t('pullRequests.scanAgainDialog.starting') : failure ? t('pullRequests.tryAgain') : t('pullRequests.scanAgainButton')}
        </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
