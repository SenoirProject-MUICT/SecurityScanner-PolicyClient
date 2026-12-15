import { useState } from 'react'
import { AlertCircle, ArrowRight, ExternalLink, GitMerge, GitPullRequest, GitPullRequestClosed, LoaderCircle, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { BRAND } from '@/constants/brand'
import { shortSha } from '@/libs/repositories/format'
import { usePullRequestActions } from '@/libs/repositories/hooks'
import type { MergeMethod, PullRequestStatus, ReviewRequest } from '@/libs/repositories'

const methodLabels: Record<MergeMethod, { name: string; action: string }> = {
  merge: { name: 'Create a merge commit', action: 'Merge pull request' },
  squash: { name: 'Squash and merge', action: 'Squash and merge' },
  rebase: { name: 'Rebase and merge', action: 'Rebase and merge' },
}
const reviewLabels = { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' }
// Busy and unavailable buttons stay focusable, so keyboard users keep their place and can read why.
const keepFocus = { focusableWhenDisabled: true, className: 'aria-disabled:opacity-50' } as const

function messageOf(cause: unknown) { return cause instanceof Error ? cause.message : 'Please try again.' }

export function PullRequestActions({ request, status, canAct }: { request: ReviewRequest; status: PullRequestStatus; canAct: boolean }) {
  const actions = usePullRequestActions(request.id)
  const [dialog, setDialog] = useState<'merge' | 'close' | 'reopen' | null>(null)
  const open = status.state === 'open'
  const blockedReason = !status.githubLogin ? null
    : open ? status.actions.merge.reason ?? status.actions.close.reason
      : status.state === 'closed' ? status.actions.reopen.reason : null

  async function authorize() {
    try { await actions.authorize() } catch (cause) { toast.error('Could not authorize GitHub', { description: messageOf(cause) }) }
  }

  return <section aria-label="Merge status" className="mb-8 flex flex-col gap-3">
    <PermissionNotice permissions={status.permissions} />
    <Card>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5"><Badge variant="outline" className="h-auto min-w-0 font-mono whitespace-normal [overflow-wrap:anywhere]">{status.sourceBranch}</Badge><ArrowRight aria-label="into" className="size-3.5" /><Badge variant="outline" className="h-auto min-w-0 font-mono whitespace-normal [overflow-wrap:anywhere]">{status.targetBranch}</Badge></span>
          <span className="text-muted-foreground">Head <code className="font-mono">{shortSha(status.headSha)}</code></span>
          {status.reviewDecision && <span className="text-muted-foreground">Review: <span className="font-medium text-foreground">{reviewLabels[status.reviewDecision]}</span></span>}
          {open && <span className="text-muted-foreground">Conflicts: <span className="font-medium text-foreground">{status.mergeable === 'conflicting' ? 'Yes' : status.mergeable === 'mergeable' ? 'None' : 'Checking…'}</span></span>}
        </div>

        {status.state === 'merged'
          ? <p id="merged-notice" tabIndex={-1} className="flex items-center gap-2 rounded text-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"><GitMerge aria-hidden="true" className="size-4 text-primary" />This pull request has been merged.</p>
          : !canAct
            ? <p className="text-sm text-muted-foreground">Merging, closing and reopening pull requests is done by a security admin or the workspace owner.</p>
            : !status.githubLogin
            ? <div className="flex flex-col items-start gap-2">
                <p className="text-sm text-muted-foreground">To {open ? 'merge or close' : 'reopen'} this pull request, authorize your own GitHub account. GitHub applies your permissions and records you as the person who did it.</p>
                <Button {...keepFocus} disabled={actions.isAuthorizing || actions.isCompletingLink} onClick={() => void authorize()}>{(actions.isAuthorizing || actions.isCompletingLink) && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Authorize GitHub</Button>
              </div>
            : <div className="flex flex-col gap-2">
                <div className="flex flex-wrap gap-2">
                  {open && <>
                    <Button id="merge-pull-request" {...keepFocus} disabled={!status.actions.merge.allowed} aria-describedby={blockedReason ? 'action-reason' : undefined} onClick={() => setDialog('merge')}><GitMerge data-icon="inline-start" />Merge…</Button>
                    <Button id="close-pull-request" variant="outline" {...keepFocus} disabled={!status.actions.close.allowed} aria-describedby={blockedReason ? 'action-reason' : undefined} onClick={() => setDialog('close')}><GitPullRequestClosed data-icon="inline-start" />Close pull request</Button>
                  </>}
                  {status.state === 'closed' && <Button id="reopen-pull-request" variant="outline" {...keepFocus} disabled={!status.actions.reopen.allowed} aria-describedby={blockedReason ? 'action-reason' : undefined} onClick={() => setDialog('reopen')}><GitPullRequest data-icon="inline-start" />Reopen pull request</Button>}
                </div>
                {blockedReason && <p id="action-reason" className="text-sm text-muted-foreground">{blockedReason}</p>}
                <p className="text-xs text-muted-foreground">Acting on GitHub as <span className="font-medium">@{status.githubLogin}</span> · <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={actions.isUnlinking} onClick={() => void actions.unlink()}>Stop using this account</Button></p>
              </div>}
        <a href={request.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 self-start text-sm text-primary underline-offset-4 hover:underline">Open on GitHub<ExternalLink aria-hidden="true" className="size-3.5" /></a>
      </CardContent>
    </Card>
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
      toast.success('Pull request merged', { description: `#${request.number} was merged into ${status.targetBranch}.` })
      onClose()
    } catch (cause) { setError(messageOf(cause)) }
  }

  return <>
    <DialogHeader>
      <DialogTitle>Merge #{request.number}?</DialogTitle>
      <DialogDescription>This merges <span className="font-mono">{status.sourceBranch}</span> into <span className="font-mono">{status.targetBranch}</span> on GitHub as @{status.githubLogin}.</DialogDescription>
    </DialogHeader>
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="merge-method">Merge method</Label>
        <Select value={method} onValueChange={(value) => { if (value) setMethod(value as MergeMethod) }}>
          <SelectTrigger id="merge-method" className="w-full"><span>{methodLabels[method].name}</span></SelectTrigger>
          <SelectContent>{status.mergeMethods.map((value) => <SelectItem key={value} value={value}>{methodLabels[value].name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {method === 'rebase'
        ? <p className="text-sm text-muted-foreground">Rebasing keeps each commit’s own message.</p>
        : <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="merge-title">Commit title</Label>
              <Input id="merge-title" maxLength={256} value={text[method].title} onChange={(event) => setText({ ...text, [method]: { ...text[method], title: event.target.value } })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="merge-message">Commit message</Label>
              <Textarea id="merge-message" rows={4} className="max-h-48" value={text[method].message} onChange={(event) => setText({ ...text, [method]: { ...text[method], message: event.target.value } })} />
            </div>
          </>}
      {status.mergeState === 'unstable' && <p className="text-sm text-amber-700 dark:text-amber-400">Some checks that are not required are failing or still running.</p>}
      {moved && <p role="alert" className="text-sm text-destructive">New commits were pushed while this was open. Close it and review them before merging.</p>}
      {!status.actions.merge.allowed && status.state === 'open' && <p role="alert" className="text-sm text-destructive">{status.actions.merge.reason}</p>}
      {error && <Alert variant="destructive"><AlertCircle /><AlertDescription className="[overflow-wrap:anywhere]">{error}</AlertDescription></Alert>}
    </div>
    <DialogFooter>
      <Button variant="outline" disabled={actions.isMerging} onClick={onClose}>Cancel</Button>
      <Button {...keepFocus} disabled={actions.isMerging || moved || !status.actions.merge.allowed} onClick={() => void confirm()}>
        {actions.isMerging && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{actions.isMerging ? 'Merging…' : methodLabels[method].action}
      </Button>
    </DialogFooter>
  </>
}

function StateDialog({ action, request, status, actions, onClose }: DialogProps & { action: 'close' | 'reopen' | null }) {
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
      toast.success(closing ? 'Pull request closed' : 'Pull request reopened')
      dismiss()
    } catch (cause) { setError(messageOf(cause)) }
  }

  return <AlertDialog open={action !== null} onOpenChange={(open) => { if (!open && !busy) dismiss() }}>
    {/* After Cancel the opening button is still there; after acting it is not. */}
    <AlertDialogContent finalFocus={() => document.getElementById(`${shown}-pull-request`) ?? replacement() ?? true}>
      <AlertDialogHeader>
        <AlertDialogTitle>{closing ? 'Close' : 'Reopen'} #{request.number}?</AlertDialogTitle>
        <AlertDialogDescription>
          {closing ? 'This closes the pull request on GitHub without merging it. You can reopen it later.' : 'This reopens the pull request on GitHub.'} It is done as @{status.githubLogin}.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error && <Alert variant="destructive"><AlertCircle /><AlertDescription className="[overflow-wrap:anywhere]">{error}</AlertDescription></Alert>}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
        <AlertDialogAction variant={closing ? 'destructive' : 'default'} {...keepFocus} disabled={busy} onClick={() => void confirm()}>
          {busy ? (closing ? 'Closing…' : 'Reopening…') : closing ? 'Close pull request' : 'Reopen pull request'}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function PermissionNotice({ permissions }: { permissions: PullRequestStatus['permissions'] }) {
  if (!permissions.fixedBy) return null
  return <Alert>
    <ShieldAlert />
    <AlertTitle>The GitHub App needs more permissions</AlertTitle>
    <AlertDescription className="flex flex-col items-start gap-2">
      <span>
        {permissions.fixedBy === 'owner'
          ? `An owner of ${permissions.account} has to approve the App’s new permissions on GitHub.`
          : `Whoever runs ${BRAND.name} has to add these to the App on GitHub, and then an owner approves them.`}
        {' '}Missing: {permissions.grant.join(', ')}. Until then some checks or actions are unavailable.
      </span>
      {permissions.url && <a href={permissions.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">{permissions.fixedBy === 'owner' ? 'Review permissions on GitHub' : 'Open the App’s permissions'}<ExternalLink aria-hidden="true" className="size-3.5" /></a>}
    </AlertDescription>
  </Alert>
}
