import { ButtonSpinner } from '@/components/ui/button-spinner'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Lock, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useRepositoryConnectionActions, useRepositoryConnections } from '@/libs/repositories/hooks'
import type { RepositoryConnection } from '@/libs/repositories'

type LinkRepositoriesDialogProps = { connectionId: string | null; onClose: () => void }

export function LinkRepositoriesDialog({ connectionId, onClose }: LinkRepositoriesDialogProps) {
  const { isLinking } = useRepositoryConnectionActions()
  // Remembered so the list is still there while the dialog closes.
  const [shownId, setShownId] = useState(connectionId)
  if (connectionId && connectionId !== shownId) setShownId(connectionId)
  return <Dialog open={Boolean(connectionId)} onOpenChange={(open) => { if (!open && !isLinking) onClose() }}>
    <DialogContent className="sm:max-w-lg">
      {shownId && <RepositoryPicker connectionId={shownId} onClose={onClose} />}
    </DialogContent>
  </Dialog>
}

function RepositoryPicker({ connectionId, onClose }: { connectionId: string; onClose: () => void }) {
  const { t } = useTranslation('reviews')
  const { connections } = useRepositoryConnections({ watchAccess: true })
  const { setLinkedRepositories, isLinking } = useRepositoryConnectionActions()
  const connection = connections.find((item) => item.id === connectionId)
  const [selected, setSelected] = useState(() => new Set(linkedIds(connection)))
  const [search, setSearch] = useState('')

  const repositories = connection?.repositories ?? []
  const term = search.trim().toLowerCase()
  const visible = term ? repositories.filter((repository) => repository.fullName.toLowerCase().includes(term)) : repositories
  const linked = new Set(linkedIds(connection))
  const adding = repositories.filter((repository) => selected.has(repository.id) && !linked.has(repository.id)).length
  const removing = repositories.filter((repository) => !selected.has(repository.id) && linked.has(repository.id)).length
  const isUnlinkingOnly = removing > 0 && adding === 0

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function save() {
    if (!connection) return
    // Ids the App can no longer see are dropped rather than sent, so a repository removed on GitHub meanwhile does not fail the save.
    const repositoryIds = repositories.filter((repository) => selected.has(repository.id)).map((repository) => repository.id)
    try {
      await setLinkedRepositories({ connectionId: connection.id, repositoryIds })
      toast.success(t('repositories.linkDialog.updatedToast'), { description: summary(adding, removing, t) })
      onClose()
    } catch (cause) { toast.error(t('repositories.linkDialog.updateFailedToast'), { description: cause instanceof Error ? cause.message : t('repositories.tryAgainPlease') }) }
  }

  if (!connection) return <DialogHeader><DialogTitle>{t('repositories.linkDialog.title')}</DialogTitle><DialogDescription>{t('repositories.linkDialog.missingConnection')}</DialogDescription></DialogHeader>

  return <>
    <DialogHeader>
      <DialogTitle>{t('repositories.linkDialog.title')}</DialogTitle>
      <DialogDescription>{t('repositories.linkDialog.description', { account: connection.accountLogin })}</DialogDescription>
    </DialogHeader>

    {repositories.length > 0 && <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" aria-label={t('repositories.linkDialog.search')} placeholder={t('repositories.linkDialog.search')} className="pl-8" value={search} onChange={(event) => setSearch(event.target.value)} />
    </div>}

    {repositories.length === 0
      ? <p className="rounded-lg border border-dashed p-4 text-muted-foreground">{t('repositories.linkDialog.noneVisible', { account: connection.accountLogin })}</p>
      : <ul aria-label={t('repositories.linkDialog.listAria')} className="-mx-1 flex max-h-80 flex-col overflow-y-auto">
          {visible.map((repository) => <li key={repository.id}>
            <label className="flex cursor-pointer items-center gap-3 rounded-md px-1 py-2 hover:bg-muted/50">
              <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected.has(repository.id)} onChange={() => toggle(repository.id)} disabled={isLinking} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="text-muted-foreground">{repository.owner}/</span><span className="font-medium">{repository.name}</span></span>
              {repository.isPrivate && <Badge variant="outline"><Lock />{t('repositories.linkDialog.private')}</Badge>}
            </label>
          </li>)}
          {visible.length === 0 && <li className="px-1 py-2 text-muted-foreground">{t('repositories.linkDialog.noMatch', { query: search.trim() })}</li>}
        </ul>}

    <p className="text-muted-foreground">
      {t('repositories.linkDialog.missingBefore')}{' '}
      <a href={connection.manageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-3">{t('repositories.linkDialog.giveAccess')}<ExternalLink aria-hidden="true" className="size-3.5" /></a>
      {' '}{t('repositories.linkDialog.missingAfter')}
    </p>

    {removing > 0 && <p className="text-destructive">{t(removing === 1 ? 'repositories.linkDialog.unlinkOne' : 'repositories.linkDialog.unlinkMany', { count: removing })}</p>}

    <DialogFooter>
      <Button variant="outline" disabled={isLinking} onClick={onClose}>{t('securityReviews.common.cancel')}</Button>
      <Button focusableWhenDisabled className={isUnlinkingOnly ? 'border-(--danger-strong) bg-(--danger-strong) text-(--danger-confirm-text) hover:border-(--danger-hover) hover:bg-(--danger-hover) focus-visible:border-(--danger-border) focus-visible:ring-(--danger-strong)/25 aria-disabled:opacity-50 dark:focus-visible:ring-(--danger-strong)/40' : 'primary-action aria-disabled:opacity-50'} disabled={isLinking || (adding === 0 && removing === 0)} onClick={() => void save()}>
        <ButtonSpinner active={isLinking} />
        {isLinking ? t('repositories.linkDialog.saving') : saveLabel(adding, removing, t)}
      </Button>
    </DialogFooter>
  </>
}

function linkedIds(connection: RepositoryConnection | undefined) {
  return (connection?.repositories ?? []).filter((repository) => repository.isLinked).map((repository) => repository.id)
}

function plural(count: number, t: TFunction<'reviews'>) { return t(count === 1 ? 'repositories.linkDialog.repoOne' : 'repositories.linkDialog.repoOther', { count }) }
function saveLabel(adding: number, removing: number, t: TFunction<'reviews'>) {
  if (adding && !removing) return t('repositories.linkDialog.link', { repos: plural(adding, t) })
  if (removing && !adding) return t('repositories.linkDialog.unlink', { repos: plural(removing, t) })
  return t('repositories.linkDialog.save')
}
function summary(adding: number, removing: number, t: TFunction<'reviews'>) {
  return [adding && t('repositories.linkDialog.summaryAdding', { repos: plural(adding, t) }), removing && t('repositories.linkDialog.summaryRemoving', { repos: plural(removing, t) })].filter(Boolean).join(' ')
}
