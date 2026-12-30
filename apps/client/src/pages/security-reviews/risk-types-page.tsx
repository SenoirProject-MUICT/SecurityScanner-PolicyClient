import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useLocation } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { PageHeading } from '@/components/page-heading'
import { AddRiskTypeDialog } from '@/components/scan-reviews/add-risk-type-dialog'
import { StateView } from '@/components/state-view/state-view'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { formatRelative } from '@/libs/repositories/format'
import { useRiskTypes, useScanReviewActions } from '@/libs/scan-reviews/hooks'
import type { RiskType } from '@/libs/scan-reviews/types'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function RiskTypesPage() {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  // Breadcrumb steps get the workspace prefix from the shell; direct links need it added here.
  const queuePath = '/security-reviews'
  const queueHref = withWorkspaceId(queuePath, workspaceId)
  usePageBreadcrumb([{ label: t('securityReviews.title'), to: queuePath }, { label: t('riskTypes.title') }])
  const { canManageRiskTypes } = useWorkspacePermissions()
  const { types, isLoading, error, refetch } = useRiskTypes()
  const actions = useScanReviewActions()
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  /** The type just added, scrolled into view once the list holds it. */
  const addedKey = useRef<string | null>(null)
  const { hash } = useLocation()
  const [removing, setRemoving] = useState<RiskType | null>(null)
  const active = types.filter((type) => !type.removed_at)
  const removed = types.filter((type) => type.removed_at)

  // The self-approval switch moved; old links and bookmarks still reach it.
  const showLoading = useLoadingIndicator(isLoading)
  if (hash === '#self-approval' && canManageRiskTypes) return <Navigate replace to={withWorkspaceId('/workspace-management?section=policy-review#self-approval', workspaceId)} />

  return <div className="w-full">
    <PageHeading className="max-sm:flex-col" title={t('riskTypes.title')} description={canManageRiskTypes ? t('riskTypes.descriptionManage') : t('riskTypes.descriptionReadOnly')}
      actions={<>
        <Button variant="outline" className="max-sm:h-11" nativeButton={false} render={<Link role="link" to={queueHref} />}>{t('riskTypes.backToReviews')}</Button>
        {canManageRiskTypes && !isLoading && !(error && !types.length) && <Button ref={addButton} className="max-sm:h-11" onClick={() => setAdding(true)}>{t('riskTypes.add')}</Button>}
      </>} />
    {(isLoading || showLoading) ? <LoadingStatus visible={showLoading} label={t('riskTypes.loading')}>{[0, 1, 2, 3].map((item) => <div key={item} className="border-b py-3"><Skeleton className="h-5 w-48" /><Skeleton className="mt-2 h-4 w-3/4" /></div>)}</LoadingStatus>
      : error && !types.length ? <StateView kind="error" size="section" title={t('riskTypes.loadFailed')} description={error} action={{ label: t('securityReviews.tryAgain'), onClick: () => void refetch() }} />
      : <>
        <ul aria-label={t('riskTypes.title')} className="m-0 list-none p-0">
          {active.map((type) => <li key={type.key} ref={(node) => { if (node && addedKey.current === type.key) { addedKey.current = null; node.scrollIntoView({ block: 'nearest' }) } }} className="flex items-start justify-between gap-4 border-b py-3">
            <div className="min-w-0"><p className="font-medium [overflow-wrap:anywhere]">{type.name}{type.custom && <span className="ml-2 text-xs font-normal text-muted-foreground">{t('riskTypes.addedByWorkspace')}</span>}</p><p className="text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">{type.definition}</p></div>
            {canManageRiskTypes && <Button variant="outline" size="sm" className="workspace-danger-button max-sm:h-11" onClick={() => setRemoving(type)} aria-label={t('riskTypes.removeAria', { name: type.name })}>{t('riskTypes.remove')}</Button>}
          </li>)}
        </ul>
        {removed.length > 0 && <section aria-label={t('riskTypes.removedAria')} className="mt-8">
          <h2 className="mb-1 text-[length:var(--type-base)] font-semibold">{t('riskTypes.removedTitle')}</h2>
          <p className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t('riskTypes.removedBody')}</p>
          <ul className="m-0 list-none p-0">{removed.map((type) => <li key={type.key} className="border-b py-2.5"><p>{type.name} <span className="text-xs text-muted-foreground">{t('riskTypes.removedMeta', { when: type.removed_at ? formatRelative(type.removed_at) : '' })}</span></p><p className="text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">{type.definition}</p></li>)}</ul>
        </section>}
      </>}
    {canManageRiskTypes && <AddRiskTypeDialog open={adding} onOpenChange={setAdding} returnFocus={addButton} onAdded={(key) => { addedKey.current = key }} />}
    <AlertDialog open={Boolean(removing)} onOpenChange={(next) => { if (!next) setRemoving(null) }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('riskTypes.removeTitle', { name: removing?.name ?? '' })}</AlertDialogTitle><AlertDialogDescription>{t('riskTypes.removeBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('riskTypes.keepIt')}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { const type = removing; setRemoving(null); if (type) actions.removeRiskType.mutate(type.key, { onSuccess: () => toast.success(t('riskTypes.removedToast', { name: type.name })), onError: (failure) => toast.error(failure.message) }) }}>{t('riskTypes.remove')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
