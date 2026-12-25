import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { usePullRequestActions } from '@/libs/repositories/hooks'
import { scanReviewKeys } from '@/libs/scan-reviews/hooks'
import { useWorkspaceMembers, useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { ReviewApproval } from '@/libs/scan-reviews/types'

const list = new Intl.ListFormat('en', { type: 'disjunction' })

/** One plain explanation of why this person cannot mark the review safe, and what to do about it. */
export function SafeBlocked({ approval, requestId, nameOf }: { approval: ReviewApproval; requestId: string | null; nameOf: (id: string | null) => string }) {
  const others = approval.eligible_reviewer_ids.map(nameOf)
  if (approval.reason === 'own_pull_request') return others.length
    ? <p>You opened this pull request, so you can’t mark it safe. {list.format(others)} can.</p>
    : <NobodyElse />
  if (approval.reason === 'author_unknown') return <p>Zentra couldn’t read who opened this pull request, so it can’t be marked safe yet. Reload to try again.</p>
  return <>
    <p>Link your GitHub account before marking this safe, so Zentra can tell you apart from the author.</p>
    {requestId && <LinkGithub requestId={requestId} />}
  </>
}

const SETTING = 'Let people approve their own pull requests'

function NobodyElse() {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { canManageRiskTypes: isOwner } = useWorkspacePermissions()
  const { members } = useWorkspaceMembers()
  const owner = members.find((member) => member.role === 'owner')?.name
  return <>
    <p>You opened this pull request, so you can’t mark it safe. Nobody else in this workspace can mark it safe yet: another security admin or owner has to link their GitHub account.</p>
    <p className="mt-1.5">{isOwner
      ? <>Or turn on <Link className="text-foreground underline underline-offset-2" to={withWorkspaceId('/workspace-management?section=policy-review#self-approval', workspaceId)}>{SETTING}</Link>.</>
      : `Or ask ${owner ? `${owner}, the workspace owner,` : 'the workspace owner'} to turn on “${SETTING}”.`}</p>
  </>
}

function LinkGithub({ requestId }: { requestId: string }) {
  const { authorize, isAuthorizing } = usePullRequestActions(requestId)
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  // GitHub usually takes the page away and back; when it answers in place, ask again who may approve.
  const link = () => authorize().then(() => queryClient.invalidateQueries({ queryKey: scanReviewKeys.all(workspaceId) }))
  return <Button type="button" variant="outline" size="sm" className="mt-2 max-sm:h-11" disabled={isAuthorizing}
    onClick={() => void link().catch((error: unknown) => toast.error('Could not link GitHub', { description: error instanceof Error ? error.message : undefined }))}>Link GitHub</Button>
}
