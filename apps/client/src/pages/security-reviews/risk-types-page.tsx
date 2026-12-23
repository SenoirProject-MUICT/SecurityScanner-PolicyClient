import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { PageHeading } from '@/components/page-heading'
import { ApprovalSetting } from '@/components/scan-reviews/approval-setting'
import { StateView } from '@/components/state-view/state-view'
import { ApiError } from '@/libs/api/client'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { formatRelative } from '@/libs/repositories/format'
import { useRiskTypes, useScanReviewActions } from '@/libs/scan-reviews/hooks'
import type { RiskType } from '@/libs/scan-reviews/types'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)

export function RiskTypesPage() {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  // Breadcrumb steps get the workspace prefix from the shell; direct links need it added here.
  const queuePath = '/security-reviews'
  const queueHref = withWorkspaceId(queuePath, workspaceId)
  usePageBreadcrumb([{ label: 'Security reviews', to: queuePath }, { label: 'Risk types' }])
  const { canManageRiskTypes } = useWorkspacePermissions()
  const { types, isLoading, error, refetch } = useRiskTypes()
  const actions = useScanReviewActions()
  const [name, setName] = useState('')
  const [definition, setDefinition] = useState('')
  const [formError, setFormError] = useState('')
  const [removing, setRemoving] = useState<RiskType | null>(null)
  const active = types.filter((type) => !type.removed_at)
  const removed = types.filter((type) => type.removed_at)

  function add(event: React.FormEvent) {
    event.preventDefault()
    const key = slug(name)
    if (!name.trim() || !definition.trim()) return setFormError('Give the risk type a name and a one-line definition.')
    if (!key) return setFormError('The name needs at least one letter or number.')
    setFormError('')
    actions.addRiskType.mutate({ key, name: name.trim(), definition: definition.trim() }, {
      onSuccess: () => { setName(''); setDefinition(''); toast.success(`Added ${name.trim()}`) },
      onError: (failure) => setFormError(failure instanceof ApiError && failure.status === 409 ? 'A risk type with that name already exists in this workspace.' : failure.message),
    })
  }

  return <div className="w-full">
    <PageHeading title="Risk types" description={canManageRiskTypes ? 'The list reviewers pick from. Removing a type keeps it readable on reviews that already used it.' : 'The list reviewers pick from. Only the workspace owner can change it.'}
      actions={<Button variant="outline" className="max-sm:h-11" nativeButton={false} render={<Link role="link" to={queueHref} />}>Back to reviews</Button>} />
    {isLoading ? <LoadingStatus label="Loading risk types">{[0, 1, 2, 3].map((item) => <div key={item} className="border-b py-3"><Skeleton className="h-5 w-48" /><Skeleton className="mt-2 h-4 w-3/4" /></div>)}</LoadingStatus>
      : error && !types.length ? <StateView kind="error" size="section" title="Couldn’t load risk types" description={error} action={{ label: 'Try again', onClick: () => void refetch() }} />
      : <>
        <ul aria-label="Risk types" className="m-0 list-none p-0">
          {active.map((type) => <li key={type.key} className="flex items-start justify-between gap-4 border-b py-3">
            <div className="min-w-0"><p className="font-medium [overflow-wrap:anywhere]">{type.name}{type.custom && <span className="ml-2 text-xs font-normal text-muted-foreground">Added by your workspace</span>}</p><p className="text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">{type.definition}</p></div>
            {canManageRiskTypes && <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => setRemoving(type)} aria-label={`Remove ${type.name}`}>Remove</Button>}
          </li>)}
        </ul>
        {canManageRiskTypes && <form onSubmit={add} noValidate aria-label="Add a risk type" className="mt-8 grid max-w-xl gap-3">
          <h2 className="text-[length:var(--type-base)] font-semibold">Add a risk type</h2>
          <div><label htmlFor="risk-name" className="mb-1.5 block text-[length:var(--type-sm)] font-medium">Name</label><Input id="risk-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></div>
          <div><label htmlFor="risk-definition" className="mb-1.5 block text-[length:var(--type-sm)] font-medium">One-line definition</label><Input id="risk-definition" value={definition} maxLength={240} onChange={(event) => setDefinition(event.target.value)} /></div>
          {formError && <p role="alert" className="text-[length:var(--type-sm)] text-[var(--danger-text)]">{formError}</p>}
          <div><Button type="submit" disabled={actions.addRiskType.isPending} className="max-sm:h-11">Add risk type</Button></div>
        </form>}
        {removed.length > 0 && <section aria-label="Removed risk types" className="mt-8">
          <h2 className="mb-1 text-[length:var(--type-base)] font-semibold">Removed</h2>
          <p className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">No longer offered on new reviews. Old reviews that used them still show them.</p>
          <ul className="m-0 list-none p-0">{removed.map((type) => <li key={type.key} className="border-b py-2.5"><p>{type.name} <span className="text-xs text-muted-foreground">· removed {type.removed_at ? formatRelative(type.removed_at) : ''}</span></p><p className="text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">{type.definition}</p></li>)}</ul>
        </section>}
      </>}
    <ApprovalSetting canManage={canManageRiskTypes} ready={!isLoading} />
    <AlertDialog open={Boolean(removing)} onOpenChange={(next) => { if (!next) setRemoving(null) }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle><AlertDialogDescription>Reviewers won’t be able to pick it on new reviews. Reviews that already used it keep showing it.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Keep it</AlertDialogCancel><AlertDialogAction onClick={() => { const type = removing; setRemoving(null); if (type) actions.removeRiskType.mutate(type.key, { onSuccess: () => toast.success(`Removed ${type.name}`), onError: (failure) => toast.error(failure.message) }) }}>Remove</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
