import { useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'

export function PolicyReviewSettings() {
  const { reviewStatus, settings, refetch, isFetching, setPolicyReview, isSaving } = useWorkspaceSettings()
  const [confirmOff, setConfirmOff] = useState(false)
  const enabled = settings?.policyReviewEnabled ?? false
  const canManage = settings?.canManage ?? false

  async function save(next: boolean) {
    try {
      const { returnedToDraftCount: returned } = await setPolicyReview(next)
      toast.success(next ? 'Policy review turned on' : 'Policy review turned off', returned ? { description: `${countPolicies(returned)} returned to draft.` } : undefined)
    } catch (cause) {
      toast.error('Could not change policy review', { description: cause instanceof Error ? cause.message : 'Please try again.' })
    }
  }

  function change(next: boolean) {
    if (next) { void save(true); return }
    // Count again so the confirmation reflects what is waiting right now.
    void refetch()
    setConfirmOff(true)
  }

  return <Card className="workspace-management-card">
    <CardHeader><div className="workspace-management-card-title"><span className="workspace-management-icon"><ClipboardCheck aria-hidden="true" /></span><div><CardTitle>Policy review</CardTitle><CardDescription>Applies to everyone in this workspace.</CardDescription></div></div></CardHeader>
    <CardContent>
      {!settings ? reviewStatus === 'unavailable' ? <SettingsUnavailableNotice message="Policy review settings couldn’t be loaded right now." onRetry={() => void refetch()} /> : <Skeleton className="loading-detail-copy" aria-label="Loading policy review setting" /> : <>
        <div className="policy-review-row">
          <div className="policy-review-copy">
            <label htmlFor="policy-review">Policy review</label>
            <p id="policy-review-help">{enabled ? 'New and edited policies wait until a security admin or the owner approves them.' : 'Saving a policy publishes it right away, with no approval step. Drafts still work.'}</p>
          </div>
          <div className="policy-review-control">
            <span aria-hidden="true">{enabled ? 'On' : 'Off'}</span>
            <Switch id="policy-review" checked={enabled} readOnly={!canManage || isSaving} onCheckedChange={change} aria-describedby={canManage ? 'policy-review-help' : 'policy-review-help policy-review-permission'} />
          </div>
        </div>
        {!canManage && <p className="policy-review-note" id="policy-review-permission">Only the workspace owner can change this.</p>}
      </>}
    </CardContent>
    <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}><AlertDialogContent className="delete-dialog">
      <AlertDialogHeader><AlertDialogTitle>Turn off policy review?</AlertDialogTitle><AlertDialogDescription>{reviewStatus === 'unavailable' ? 'Could not check which policies are waiting. Close this and try again.' : isFetching || !settings ? 'Checking which policies are waiting…' : describeImpact(settings.pendingCount, settings.rejectedCount)}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Keep review on</AlertDialogCancel><AlertDialogAction disabled={isFetching || isSaving || !settings} onClick={() => { setConfirmOff(false); void save(false) }}>Turn off review</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </Card>
}

function describeImpact(pending: number, rejected: number) {
  const total = pending + rejected
  const parts = [pending && `${pending} waiting for approval`, rejected && `${rejected} rejected`].filter(Boolean).join(' and ')
  const affected = total
    ? `${countPolicies(total)} (${parts}) will return to draft. Nothing is published automatically.`
    : 'No policies are waiting for approval or rejected, so none will change.'
  return `${affected} From then on, saving a policy publishes it right away.`
}

function countPolicies(count: number) { return `${count} ${count === 1 ? 'policy' : 'policies'}` }
