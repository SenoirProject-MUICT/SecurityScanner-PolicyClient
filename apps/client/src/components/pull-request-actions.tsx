import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, ExternalLink, GitMerge, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { CheckStatusIcon } from '@/components/pull-request-checks'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { BRAND } from '@/constants/brand'
import { usePullRequestActions } from '@/libs/repositories/hooks'
import { verdict } from '@/libs/repositories/lifecycle'
import type { MergeMethod, PullRequestStatus, ReviewRequest } from '@/libs/repositories'

const methodKeys: Record<MergeMethod, { name: 'pullRequests.actions.method.merge' | 'pullRequests.actions.method.squash' | 'pullRequests.actions.method.rebase'; action: 'pullRequests.actions.mergeAction' | 'pullRequests.actions.method.squash' | 'pullRequests.actions.method.rebase' }> = {
  merge: { name: 'pullRequests.actions.method.merge', action: 'pullRequests.actions.mergeAction' },
  squash: { name: 'pullRequests.actions.method.squash', action: 'pullRequests.actions.method.squash' },
  rebase: { name: 'pullRequests.actions.method.rebase', action: 'pullRequests.actions.method.rebase' },
}
// Busy and unavailable buttons stay focusable, so keyboard users keep their place and can read why.
const keepFocus = { focusableWhenDisabled: true, className: 'aria-disabled:opacity-50' } as const

function messageOf(cause: unknown, fallback: string) { return cause instanceof Error ? cause.message : fallback }

/** The verdict on a pull request and what the viewer can do about it. `page.tsx` still passes `embedded`; the layout no longer differs. */
export function PullRequestActions({ request, status, canAct }: { request: ReviewRequest; status: PullRequestStatus; canAct: boolean; embedded?: boolean }) {
  const { t } = useTranslation('reviews')
  const actions = usePullRequestActions(request.id)
  const [dialog, setDialog] = useState<'merge' | 'close' | 'reopen' | null>(null)
  const open = status.state === 'open'
  const merged = status.state === 'merged'
  // Why the main action (Merge, or Reopen) is refused; it replaces the verdict's own explanation.
  const blockedReason = !status.githubLogin ? null
    : open ? status.actions.merge.reason
      : status.state === 'closed' ? status.actions.reopen.reason : null
  // GitHub decides Close separately, so its refusal belongs to that button only.
  const closeReason = status.githubLogin && open ? status.actions.close.reason : null
  const ownCloseReason = closeReason !== blockedReason ? closeReason : null
  const { tone, headline, why } = verdict(status)

  async function authorize() {
    try { await actions.authorize() } catch (cause) { toast.error(t('pullRequests.actions.authorizeFailed'), { description: messageOf(cause, t('pullRequests.actions.pleaseTryAgain')) }) }
  }

  return <section aria-label={t('pullRequests.actions.mergeStatus')} className="flex flex-col">
    <div className="flex items-start gap-2.5">
      {tone === 'merged'
        ? <GitMerge aria-hidden="true" className="mt-1 size-5 shrink-0 text-[var(--violet-text,currentColor)]" />
        : <CheckStatusIcon status={tone} className="mt-1 size-5" />}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <h2 className="text-lg leading-snug font-semibold tracking-tight">{headline}</h2>
        {/* The merged notice takes focus after a merge; a blocked action points at the reason. */}
        <p id={merged ? 'merged-notice' : blockedReason ? 'action-reason' : undefined} tabIndex={merged ? -1 : undefined} className="rounded text-sm text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">{blockedReason ?? why}</p>
      </div>
    </div>
    <div className="flex flex-col items-start gap-3 pl-[1.875rem] empty:hidden">
      {!merged && canAct && <div className="mt-3 flex flex-wrap gap-2 [&>button]:min-h-11 sm:[&>button]:min-h-0">
        {!status.githubLogin
          ? <Button {...keepFocus} disabled={actions.isAuthorizing || actions.isCompletingLink} onClick={() => void authorize()}>{(actions.isAuthorizing || actions.isCompletingLink) && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{t('pullRequests.actions.authorizeGithub')}</Button>
          : <>
            {open && <>
              <Button id="merge-pull-request" {...keepFocus} disabled={!status.actions.merge.allowed} aria-describedby={blockedReason ? 'action-reason' : undefined} onClick={() => setDialog('merge')}>{t('pullRequests.actions.mergeButton')}</Button>
              <Button id="close-pull-request" variant="outline" {...keepFocus} disabled={!status.actions.close.allowed} aria-describedby={ownCloseReason ? 'close-reason' : closeReason ? 'action-reason' : undefined} onClick={() => setDialog('close')}>{t('pullRequests.actions.closePr')}</Button>
            </>}
            {status.state === 'closed' && <Button id="reopen-pull-request" variant="outline" {...keepFocus} disabled={!status.actions.reopen.allowed} aria-describedby={blockedReason ? 'action-reason' : undefined} onClick={() => setDialog('reopen')}>{t('pullRequests.actions.reopenPr')}</Button>}
          </>}
      </div>}
      {ownCloseReason && <p id="close-reason" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{ownCloseReason}</p>}
      {!merged && (!canAct
        ? <p className="mt-2 text-sm text-muted-foreground">{t('pullRequests.actions.noPermission')}</p>
        : !status.githubLogin
          ? <p className="text-xs text-muted-foreground">{t(open ? 'pullRequests.actions.usesAccountOpen' : 'pullRequests.actions.usesAccountReopen')}</p>
          : <p className="text-xs text-muted-foreground">{t('pullRequests.actions.actingAs')} <span className="font-medium">@{status.githubLogin}</span> · <Button variant="link" size="sm" className="h-auto min-h-11 p-0 text-xs text-(--danger-text) hover:text-(--danger-hover-text) focus-visible:border-(--danger-border) focus-visible:ring-(--danger-strong)/25 sm:min-h-0 dark:focus-visible:ring-(--danger-strong)/40" disabled={actions.isUnlinking} onClick={() => void actions.unlink()}>{t('pullRequests.actions.stopUsingAccount')}</Button></p>)}
      <PermissionNotice permissions={status.permissions} />
    </div>
    <MergeDialog open={dialog === 'merge'} request={request} status={status} actions={actions} onClose={() => setDialog(null)} />
    <StateDialog action={dialog === 'close' || dialog === 'reopen' ? dialog : null} request={request} status={status} actions={actions} onClose={() => setDialog(null)} />
  </section>
}

// Acting removes the button that opened the dialog, so focus goes to what replaced it.
function replacement() {
  return document.getElementById('merged-notice') ?? document.getElementById('reopen-pull-request') ?? document.getElementById('close-pull-request')
}

type Actions = ReturnType<typeof usePullRequestActions>
type DialogProps = { request: ReviewRequest; status: PullRequestStatus; actions: Actions; onClose: () => void }

function MergeDialog({ open, onClose, ...props }: DialogProps & { open: boolean }) {
  return <Dialog open={open} onOpenChange={(next) => { if (!next && !props.actions.isMerging) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg" finalFocus={() => document.getElementById('merge-pull-request') ?? replacement() ?? true}>
      {/* No `open &&` here: the dialog unmounts this itself, after it has finished closing. */}
      <MergeForm {...props} onClose={onClose} />
    </DialogContent>
  </Dialog>
}

function MergeForm({ request, status, actions, onClose }: DialogProps) {
  const { t } = useTranslation('reviews')
  const [method, setMethod] = useState<MergeMethod>(status.mergeMethods[0] ?? 'merge')
  // The commit shown when the dialog opened; GitHub refuses the merge if the branch has moved since.
  const [headSha] = useState(status.headSha)
  const [text, setText] = useState(status.mergeMessages)
  const [error, setError] = useState('')
  const moved = status.headSha !== headSha

  async function confirm() {
    setError('')
    try {
      await actions.merge(method === 'rebase' ? { method, headSha } : { method, headSha, ...text[method] })
      toast.success(t('pullRequests.actions.mergedToast'), { description: t('pullRequests.actions.mergedToastBody', { number: request.number, branch: status.targetBranch }) })
      onClose()
    } catch (cause) { setError(messageOf(cause, t('pullRequests.actions.pleaseTryAgain'))) }
  }

  return <>
    <DialogHeader>
      <DialogTitle>{t('pullRequests.actions.mergeTitle', { number: request.number })}</DialogTitle>
      <DialogDescription>{t('pullRequests.actions.mergeDescStart')} <span className="font-mono">{status.sourceBranch}</span> {t('pullRequests.actions.mergeDescInto')} <span className="font-mono">{status.targetBranch}</span> {t('pullRequests.actions.mergeDescEnd', { login: status.githubLogin })}</DialogDescription>
    </DialogHeader>
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="merge-method">{t('pullRequests.actions.mergeMethod')}</Label>
        <Select value={method} onValueChange={(value) => { if (value) setMethod(value as MergeMethod) }}>
          <SelectTrigger id="merge-method" className="w-full"><span>{t(methodKeys[method].name)}</span></SelectTrigger>
          <SelectContent>{status.mergeMethods.map((value) => <SelectItem key={value} value={value}>{t(methodKeys[value].name)}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {method === 'rebase'
        ? <p className="text-sm text-muted-foreground">{t('pullRequests.actions.rebaseNote')}</p>
        : <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="merge-title">{t('pullRequests.actions.commitTitle')}</Label>
              <Input id="merge-title" maxLength={256} value={text[method].title} onChange={(event) => setText({ ...text, [method]: { ...text[method], title: event.target.value } })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="merge-message">{t('pullRequests.actions.commitMessage')}</Label>
              <Textarea id="merge-message" rows={4} className="max-h-48" value={text[method].message} onChange={(event) => setText({ ...text, [method]: { ...text[method], message: event.target.value } })} />
            </div>
          </>}
      {status.mergeState === 'unstable' && <p className="text-sm text-amber-700 dark:text-amber-400">{t('pullRequests.actions.optionalChecksFailing')}</p>}
      {moved && <p role="alert" className="text-sm text-destructive">{t('pullRequests.actions.newCommits')}</p>}
      {!status.actions.merge.allowed && status.state === 'open' && <p role="alert" className="text-sm text-destructive">{status.actions.merge.reason}</p>}
      {error && <Alert variant="destructive"><AlertCircle /><AlertDescription className="[overflow-wrap:anywhere]">{error}</AlertDescription></Alert>}
    </div>
    <DialogFooter>
      <Button variant="outline" disabled={actions.isMerging} onClick={onClose}>{t('pullRequests.common.cancel')}</Button>
      <Button {...keepFocus} disabled={actions.isMerging || moved || !status.actions.merge.allowed} onClick={() => void confirm()}>
        {actions.isMerging && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{actions.isMerging ? t('pullRequests.actions.merging') : t(methodKeys[method].action)}
      </Button>
    </DialogFooter>
  </>
}

function StateDialog({ action, request, status, actions, onClose }: DialogProps & { action: 'close' | 'reopen' | null }) {
  const { t } = useTranslation('reviews')
  const [error, setError] = useState('')
  // Kept while the dialog animates away, so its words do not change.
  const [shown, setShown] = useState<'close' | 'reopen'>('close')
  if (action && action !== shown) setShown(action)
  const busy = actions.isClosing || actions.isReopening
  const closing = shown === 'close'

  function dismiss() { setError(''); onClose() }

  async function confirm() {
    setError('')
    try {
      await (closing ? actions.close() : actions.reopen())
      toast.success(closing ? t('pullRequests.actions.closedToast') : t('pullRequests.actions.reopenedToast'))
      dismiss()
    } catch (cause) { setError(messageOf(cause, t('pullRequests.actions.pleaseTryAgain'))) }
  }

  return <AlertDialog open={action !== null} onOpenChange={(open) => { if (!open && !busy) dismiss() }}>
    {/* After Cancel the opening button is still there; after acting it is not. */}
    <AlertDialogContent finalFocus={() => document.getElementById(`${shown}-pull-request`) ?? replacement() ?? true}>
      <AlertDialogHeader>
        <AlertDialogTitle>{t(closing ? 'pullRequests.actions.closeTitle' : 'pullRequests.actions.reopenTitle', { number: request.number })}</AlertDialogTitle>
        <AlertDialogDescription>
          {t(closing ? 'pullRequests.actions.closeBody' : 'pullRequests.actions.reopenBody')} {t('pullRequests.actions.doneAs', { login: status.githubLogin })}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error && <Alert variant="destructive"><AlertCircle /><AlertDescription className="[overflow-wrap:anywhere]">{error}</AlertDescription></Alert>}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>{t('pullRequests.common.cancel')}</AlertDialogCancel>
        <AlertDialogAction variant={closing ? 'destructive' : 'default'} {...keepFocus} disabled={busy} onClick={() => void confirm()}>
          {busy ? t(closing ? 'pullRequests.actions.closing' : 'pullRequests.actions.reopening') : closing ? t('pullRequests.actions.closePr') : t('pullRequests.actions.reopenPr')}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function PermissionNotice({ permissions }: { permissions: PullRequestStatus['permissions'] }) {
  const { t } = useTranslation('reviews')
  if (!permissions.fixedBy) return null
  return <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
    <span className="font-medium text-foreground">{t('pullRequests.actions.morePermissions')}</span>{' '}
    <span>
      {t(permissions.fixedBy === 'owner' ? 'pullRequests.actions.permissionsOwner' : 'pullRequests.actions.permissionsOther', { account: permissions.account, brand: BRAND.name })}
      {' '}{t('pullRequests.actions.permissionsMissing', { grant: permissions.grant.join(', ') })}
    </span>
    {permissions.url && <> <a href={permissions.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-4">{t(permissions.fixedBy === 'owner' ? 'pullRequests.actions.reviewPermissions' : 'pullRequests.actions.openPermissions')}<ExternalLink aria-hidden="true" className="size-3" /></a></>}
  </p>
}
