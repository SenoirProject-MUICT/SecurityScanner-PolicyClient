import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { formatRestoreDate, formatRestoreDeadline, remainingTextKey, remainingUntil, shortWorkspaceId, type Remaining } from '@/libs/deleted-workspaces/deadline'
import { classifyRestoreError, restoreErrorMessage, type RestoreErrorKind, type RestoreErrorMessages } from '@/libs/deleted-workspaces/errors'
import { useDeletedWorkspaces, useRestoreWorkspace } from '@/libs/deleted-workspaces/hooks'
import type { DeletedWorkspace, RestoredWorkspace } from '@/libs/deleted-workspaces/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import './deleted-workspaces.css'

type Tr = (key: string, options?: Record<string, unknown>) => string

function remainingLabel(tr: Tr, remaining: Remaining): string {
  return tr(remainingTextKey(remaining), remaining.expired ? undefined : { count: remaining.count })
}

export default function DeletedWorkspacesSection() {
  const { t, i18n } = useTranslation('settings')
  const tr = t as unknown as Tr
  const [params, setParams] = useSearchParams()
  const deletedId = params.get('deleted')
  const query = useDeletedWorkspaces()
  const items = query.items
  const [restoring, setRestoring] = useState<DeletedWorkspace | null>(null)
  const [restored, setRestored] = useState<RestoredWorkspace | null>(null)
  const justDeleted = deletedId ? items.find((item) => item.id === deletedId) : undefined
  const language = i18n.language

  function clearDeletedParam() {
    if (!params.has('deleted')) return
    const next = new URLSearchParams(params)
    next.delete('deleted')
    setParams(next, { replace: true })
  }

  return <div className="dw-section">
    <SectionHeader section={sectionById('deleted-workspaces')} />

    {restored ? <RestoredView result={restored} onBackToList={() => setRestored(null)} /> : query.isPending ? (
      <div className="dw-list" role="status" aria-label={tr('deletedWorkspaces.loading')}>
        {[0, 1, 2].map((row) => <div className="dw-skeleton-row" key={row}>
          <Skeleton className="dw-skeleton-title" />
          <Skeleton className="dw-skeleton-meta" />
        </div>)}
      </div>
    ) : query.isError && !query.data ? (
      <StateView kind="error" size="section" headingLevel={3}
        title={tr('deletedWorkspaces.errorTitle')}
        description={tr('deletedWorkspaces.errorBody')}
        action={{ label: tr('deletedWorkspaces.tryAgain'), onClick: () => void query.refetch() }} />
    ) : justDeleted ? (
      <DeletedResultView item={justDeleted} language={language} tr={tr} onShowList={clearDeletedParam} />
    ) : !items.length ? (
      <StateView kind="empty" size="section" headingLevel={3}
        title={tr('deletedWorkspaces.emptyTitle')}
        description={tr('deletedWorkspaces.emptyBody')}
        action={{ label: tr('deletedWorkspaces.allWorkspaces'), to: '/' }} />
    ) : <>
      {query.isError && <StateNotice kind="error" message={tr('deletedWorkspaces.refreshFailed')} action={{ label: tr('deletedWorkspaces.tryAgain'), onClick: () => void query.refetch() }} />}
      <div className="dw-list">
        {items.map((item) => <DeletedRow key={item.id} item={item} language={language} tr={tr} onRestore={() => setRestoring(item)} />)}
      </div>
      {query.hasNextPage && <div className="dw-actions">
        <Button type="button" variant="outline" disabled={query.isFetchingNextPage} focusableWhenDisabled onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? tr('deletedWorkspaces.loadingMore') : tr('deletedWorkspaces.loadMore')}
        </Button>
      </div>}
      <div className="dw-actions">
        <Link className="dw-link" to="/">{tr('deletedWorkspaces.allWorkspaces')}</Link>
      </div>
    </>}

    {restoring && <RestoreWorkspaceDialog key={restoring.id} item={restoring} tr={tr} language={language}
      onClose={() => setRestoring(null)}
      onStale={() => void query.refetch()}
      onRestored={(result) => { setRestoring(null); setRestored(result); clearDeletedParam() }} />}
  </div>
}

function DeletedRow({ item, language, tr, onRestore }: { item: DeletedWorkspace; language: string; tr: Tr; onRestore: () => void }) {
  const remaining = remainingUntil(item.purgeAfter)
  const purging = item.state === 'purging'
  const expired = purging || remaining.expired
  return <div className="dw-row">
    <div className="dw-row-main">
      <strong>{item.name} · {shortWorkspaceId(item.id)}</strong>
      <p>
        <span>{tr('deletedWorkspaces.deletedOn', { date: formatRestoreDate(item.deletedAt, language) })}</span>
        <br />
        <span>{tr('deletedWorkspaces.restoreBy', { date: formatRestoreDeadline(item.purgeAfter, language) })}</span>
      </p>
    </div>
    <div className="dw-row-side">
      <span className={`safety-status ${expired ? 'is-muted' : 'is-wait'}`} role="status">
        {!expired && <Clock aria-hidden="true" />}
        {purging ? tr('deletedWorkspaces.removing') : remainingLabel(tr, remaining)}
      </span>
      {!expired && <Button type="button" className="dw-restore-button" onClick={onRestore}>{tr('deletedWorkspaces.restore')}</Button>}
    </div>
  </div>
}

function DeletedResultView({ item, language, tr, onShowList }: { item: DeletedWorkspace; language: string; tr: Tr; onShowList: () => void }) {
  const remaining = remainingUntil(item.purgeAfter)
  return <div className="dw-result">
    <span className={`safety-status ${remaining.expired ? 'is-muted' : 'is-wait'}`} role="status">
      {!remaining.expired && <Clock aria-hidden="true" />}
      {remainingLabel(tr, remaining)}
    </span>
    <h3 className="dw-result-title">{tr('deletedWorkspaces.deletedResultTitle', { name: item.name })}</h3>
    <p className="dw-result-desc">{tr('deletedWorkspaces.deletedResultBody', { date: formatRestoreDeadline(item.purgeAfter, language) })}</p>
    <p className="dw-result-desc">{tr('deletedWorkspaces.newKeysNote')}</p>
    <div className="dw-actions">
      <Button type="button" onClick={onShowList}>{tr('deletedWorkspaces.backToList')}</Button>
      <Link className="dw-link" to="/">{tr('deletedWorkspaces.allWorkspaces')}</Link>
    </div>
  </div>
}

function RestoredView({ result, onBackToList }: { result: RestoredWorkspace; onBackToList: () => void }) {
  const { t } = useTranslation('settings')
  const tr = t as unknown as Tr
  const navigate = useNavigate()
  const enterWorkspace = useWorkspaceStore((state) => state.enterWorkspace)
  const paused = result.integrationState === 'paused'

  function reconnectGithub() {
    enterWorkspace(result.workspaceId)
    navigate(withWorkspaceId('/workspace-management?section=integrations', result.workspaceId))
  }

  return <div className="dw-result">
    <span className="safety-status" role="status"><CheckCircle2 aria-hidden="true" />{tr('deletedWorkspaces.restoredStatus', { name: result.name })}</span>
    <h3 className="dw-result-title">{tr('deletedWorkspaces.restoredTitle')}</h3>
    <p className="dw-result-desc">{tr('deletedWorkspaces.restoredBody')}</p>
    {paused && <div className="dw-row">
      <div className="dw-row-main">
        <strong>{tr('deletedWorkspaces.githubLabel')}</strong>
        <p>{tr('deletedWorkspaces.githubPausedBody')}</p>
      </div>
      <div className="dw-row-side">
        <span className="safety-status is-wait"><Clock aria-hidden="true" />{tr('deletedWorkspaces.paused')}</span>
        <Button type="button" variant="outline" onClick={reconnectGithub}>{tr('deletedWorkspaces.reconnectGithub')}</Button>
      </div>
    </div>}
    <div className="dw-row">
      <div className="dw-row-main">
        <strong>{tr('deletedWorkspaces.membersLabel')}</strong>
        <p>{tr('deletedWorkspaces.membersBody')}</p>
      </div>
    </div>
    <div className="dw-actions">
      <Button type="button" onClick={onBackToList}>{tr('deletedWorkspaces.backToList')}</Button>
      <Link className="dw-link" to="/">{tr('deletedWorkspaces.allWorkspaces')}</Link>
    </div>
  </div>
}

type RestoreDialogProps = {
  item: DeletedWorkspace
  tr: Tr
  language: string
  onClose: () => void
  onRestored: (result: RestoredWorkspace) => void
  onStale: () => void
}

function RestoreWorkspaceDialog({ item, tr, language, onClose, onRestored, onStale }: RestoreDialogProps) {
  const mutation = useRestoreWorkspace()
  const [name, setName] = useState(item.name)
  const [error, setError] = useState('')
  const busy = mutation.isPending
  const trimmed = name.trim()
  const tooLong = trimmed.length > 100

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (tooLong) { setError(tr('deletedWorkspaces.restoreNameTooLong')); return }
    setError('')
    const input: { revision: number; name?: string } = { revision: item.revision }
    if (trimmed && trimmed !== item.name) input.name = trimmed
    try {
      const result = await mutation.mutateAsync({ workspaceId: item.id, input })
      onRestored(result)
    } catch (cause) {
      const kind = classifyRestoreError(cause)
      if (kind === 'window_closed' || kind === 'revision_conflict' || kind === 'not_found' || kind === 'already_active') onStale()
      const messages: RestoreErrorMessages = {
        window_closed: tr('deletedWorkspaces.errors.windowClosed'),
        revision_conflict: tr('deletedWorkspaces.errors.revisionConflict'),
        already_active: tr('deletedWorkspaces.errors.alreadyActive'),
        not_found: tr('deletedWorkspaces.errors.notFound'),
        invalid_name: tr('deletedWorkspaces.errors.invalidName'),
        rate_limited: tr('deletedWorkspaces.errors.rateLimited'),
        offline: tr('deletedWorkspaces.errors.offline'),
        generic: tr('deletedWorkspaces.errors.generic'),
      }
      const kindForMessage: RestoreErrorKind = kind
      setError(restoreErrorMessage(kindForMessage, cause instanceof Error ? cause.message : undefined, messages))
    }
  }

  return <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
    <DialogContent className="dw-restore-dialog">
      <DialogHeader>
        <DialogTitle>{tr('deletedWorkspaces.restoreDialogTitle')}</DialogTitle>
        <DialogDescription>
          <span className="dw-dialog-id">{tr('deletedWorkspaces.restoreDialogIdentity', { name: item.name, id: shortWorkspaceId(item.id) })}</span>
          {' '}{tr('deletedWorkspaces.restoreBy', { date: formatRestoreDeadline(item.purgeAfter, language) })}.
        </DialogDescription>
      </DialogHeader>
      <form className="dw-dialog-form" onSubmit={(event) => void submit(event)}>
        <p className="dw-dialog-body">{tr('deletedWorkspaces.restoreDialogBody')}</p>
        <Field>
          <FieldLabel htmlFor="restore-workspace-name">{tr('deletedWorkspaces.restoreNameLabel')}</FieldLabel>
          <Input id="restore-workspace-name" autoComplete="off" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} disabled={busy} aria-describedby="restore-workspace-name-help" />
          <p id="restore-workspace-name-help" className="dw-dialog-help">{tr('deletedWorkspaces.restoreNameHelp')}</p>
        </Field>
        {error && <Alert variant="destructive"><AlertCircle aria-hidden="true" /><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tr('deletedWorkspaces.restoreCancel')}</Button>
          <Button type="submit" disabled={busy} focusableWhenDisabled>{busy ? tr('deletedWorkspaces.restoring') : tr('deletedWorkspaces.restoreSubmit')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
