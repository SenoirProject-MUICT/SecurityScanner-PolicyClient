import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatDisjunction } from '@/libs/format'
import { usePullRequestActions } from '@/libs/repositories/hooks'
import { scanReviewKeys } from '@/libs/scan-reviews/hooks'
import { useWorkspaceMembers, useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { ReviewApproval } from '@/libs/scan-reviews/types'

/** One plain explanation of why this person cannot mark the review safe, and what to do about it. */
export function SafeBlocked({ approval, requestId, nameOf }: { approval: ReviewApproval; requestId: string | null; nameOf: (id: string | null) => string }) {
  const { t } = useTranslation('reviews')
  const others = approval.eligible_reviewer_ids.map(nameOf)
  if (approval.reason === 'own_pull_request') return others.length
    ? <p>{t('securityReviews.safeBlocked.ownWithOthers', { others: formatDisjunction(others) })}</p>
    : <NobodyElse />
  if (approval.reason === 'author_unknown') return <p>{t('securityReviews.safeBlocked.authorUnknown')}</p>
  return <>
    <p>{t('securityReviews.safeBlocked.linkPrompt')}</p>
    {requestId && <LinkGithub requestId={requestId} />}
  </>
}

function NobodyElse() {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { canManageRiskTypes: isOwner } = useWorkspacePermissions()
  const { members } = useWorkspaceMembers()
  const owner = members.find((member) => member.role === 'owner')?.name
  return <>
    <p>{t('securityReviews.safeBlocked.nobodyElse')}</p>
    <p className="mt-1.5">{isOwner
      ? <>{t('securityReviews.safeBlocked.turnOnBefore')}<Link className="text-foreground underline underline-offset-2" to={withWorkspaceId('/workspace-management?section=policy-review#self-approval', workspaceId)}>{t('securityReviews.selfApproval.setting')}</Link>{t('securityReviews.safeBlocked.turnOnAfter')}</>
      : owner ? t('securityReviews.safeBlocked.askOwnerWithName', { owner, setting: t('securityReviews.selfApproval.setting') }) : t('securityReviews.safeBlocked.askOwner', { setting: t('securityReviews.selfApproval.setting') })}</p>
  </>
}

function LinkGithub({ requestId }: { requestId: string }) {
  const { t } = useTranslation('reviews')
  const { authorize, isAuthorizing } = usePullRequestActions(requestId)
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  // GitHub usually takes the page away and back; when it answers in place, ask again who may approve.
  const link = () => authorize().then(() => queryClient.invalidateQueries({ queryKey: scanReviewKeys.all(workspaceId) }))
  return <Button type="button" variant="outline" size="sm" className="mt-2 max-sm:h-11" disabled={isAuthorizing}
    onClick={() => void link().catch((error: unknown) => toast.error(t('securityReviews.safeBlocked.linkFailed'), { description: error instanceof Error ? error.message : undefined }))}>{t('securityReviews.safeBlocked.linkGithub')}</Button>
}
