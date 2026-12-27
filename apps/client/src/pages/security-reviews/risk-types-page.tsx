import { useRef, useState } from 'react'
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
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  // Breadcrumb steps get the workspace prefix from the shell; direct links need it added here.
  const queuePath = '/security-reviews'
  const queueHref = withWorkspaceId(queuePath, workspaceId)
  usePageBreadcrumb([{ label: 'Security reviews', to: queuePath }, { label: 'Risk types' }])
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
  if (hash === '#self-approval' && canManageRiskTypes) return <Navigate replace to={withWorkspaceId('/workspace-management?section=policy-review#self-approval', workspaceId)} />

  return <div className="w-full">
    <PageHeading className="max-sm:flex-col" title="Risk types" description={canManageRiskTypes ? 'The list reviewers pick from. Removing a type keeps it readable on reviews that already used it.' : 'The list reviewers pick from. Only the workspace owner can change it.'}
      actions={<>
        <Button variant="outline" className="max-sm:h-11" nativeButton={false} render={<Link role="link" to={queueHref} />}>Back to reviews</Button>
        {canManageRiskTypes && !isLoading && !(error && !types.length) && <Button ref={addButton} className="max-sm:h-11" onClick={() => setAdding(true)}>Add risk type</Button>}
      </>} />
    {isLoading ? <LoadingStatus label="Loading risk types">{[0, 1, 2, 3].map((item) => <div key={item} className="border-b py-3"><Skeleton className="h-5 w-48" /><Skeleton className="mt-2 h-4 w-3/4" /></div>)}</LoadingStatus>
      : error && !types.length ? <StateView kind="error" size="section" title="Couldn’t load risk types" description={error} action={{ label: 'Try again', onClick: () => void refetch() }} />
      : <>
        <ul aria-label="Risk types" className="m-0 list-none p-0">
          {active.map((type) => <li key={type.key} ref={(node) => { if (node && addedKey.current === type.key) { addedKey.current = null; node.scrollIntoView({ block: 'nearest' }) } }} className="flex items-start justify-between gap-4 border-b py-3">
            <div className="min-w-0"><p className="font-medium [overflow-wrap:anywhere]">{type.name}{type.custom && <span className="ml-2 text-xs font-normal text-muted-foreground">Added by your workspace</span>}</p><p className="text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">{type.definition}</p></div>
            {canManageRiskTypes && <Button variant="outline" size="sm" className="workspace-danger-button max-sm:h-11" onClick={() => setRemoving(type)} aria-label={`Remove ${type.name}`}>Remove</Button>}
          </li>)}
        </ul>
        {removed.length > 0 && <section aria-label="Removed risk types" className="mt-8">
          <h2 className="mb-1 text-[length:var(--type-base)] font-semibold">Removed</h2>
          <p className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">No longer offered on new reviews. Old reviews that used them still show them.</p>
          <ul className="m-0 list-none p-0">{removed.map((type) => <li key={type.key} className="border-b py-2.5"><p>{type.name} <span className="text-xs text-muted-foreground">· removed {type.removed_at ? formatRelative(type.removed_at) : ''}</span></p><p className="text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">{type.definition}</p></li>)}</ul>
        </section>}
      </>}
    {canManageRiskTypes && <AddRiskTypeDialog open={adding} onOpenChange={setAdding} returnFocus={addButton} onAdded={(key) => { addedKey.current = key }} />}
    <AlertDialog open={Boolean(removing)} onOpenChange={(next) => { if (!next) setRemoving(null) }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle><AlertDialogDescription>Reviewers won’t be able to pick it on new reviews. Reviews that already used it keep showing it.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Keep it</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { const type = removing; setRemoving(null); if (type) actions.removeRiskType.mutate(type.key, { onSuccess: () => toast.success(`Removed ${type.name}`), onError: (failure) => toast.error(failure.message) }) }}>Remove</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
