/* eslint react-refresh/only-export-components: off -- gallery stories are never hot reloaded */
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { PolicyStatusBar } from '@/components/policy-detail'
import { getPolicyStatusView } from '@/libs/policies/status-view'
import { PullRequestChecks } from '@/components/pull-request-checks'
import { ReviewRequestCard } from '@/components/review-request-card'
import { UpdateDialog } from '@/components/update-dialog'
import { Button } from '@/components/ui/button'
import type { Policy, PolicyApprovalAction, PolicyApprovalEvent } from '@/libs/policies'
import type { CheckStatus, PullRequestCheck, PullRequestStatus, ReviewRequest } from '@/libs/repositories'
import type { UpdateInfo } from '@/libs/updates/api'

// Dates are fixed, a little before the clock the tests set.
const at = '2026-06-14T09:30:00.000Z'
const long = 'This sentence is deliberately long so that wrapping, truncation and spacing can be checked: reviewers must confirm that every credential, token and personal record is handled according to the agreed retention rules before anything is merged.'
const unbroken = 'feat/an-extremely-long-branch-name-that-has-no-spaces-at-all-and-keeps-going-until-it-must-wrap'

const policy: Policy = { id: 'p', workspaceId: 'w', name: 'Access control', description: 'Least privilege.', labels: ['Security'], status: 'pending', effectiveFrom: null, effectiveUntil: null, ownerId: 'me', createdBy: 'Alex Morgan', createdAt: at, updatedAt: at, version: 2, submittedBy: 'sam', submittedAt: at }

function event(action: PolicyApprovalAction, note = '', actorName = 'Sam Okafor'): PolicyApprovalEvent {
  return { id: action, workspaceId: 'w', policyId: 'p', policyName: policy.name, policyVersion: 2, action, actorId: 'sam', actorName, note, selfApproved: false, occurredAt: at }
}

function ApprovalCards() {
  const access = { canReview: true, canEdit: true, currentUserId: 'me', activeWriterCount: 2 }
  const handlers = { offline: false, isStatusUpdating: false, isBusy: false, announcement: '', onEdit() {}, onToggle() {}, onPublish() {}, onSubmit() {}, onApprove() {}, onReject() {}, onRetrySettings() {} }
  const bar = (item: Policy, events: PolicyApprovalEvent[], state: 'ready' | 'error' = 'ready', reviewEnabled: boolean | undefined = true) => <PolicyStatusBar {...handlers} policy={item} view={getPolicyStatusView(item, events, access, reviewEnabled, state)} />
  return <div className="gallery-wide">
    {bar(policy, [event('submitted')])}
    {bar({ ...policy, status: 'rejected' }, [event('rejected', long, 'Priyanka Venkataraman-Lindqvist'), event('submitted')])}
    {bar({ ...policy, status: 'draft', submittedAt: null }, [])}
    {bar(policy, [], 'error', undefined)}
  </div>
}

const request: ReviewRequest = { id: 'r', workspaceId: 'w', repositoryId: 'repo', repositoryFullName: 'acme-labs/policydesk-web', provider: 'github', number: 128, title: 'Add join code expiry', description: '', url: 'https://example.com/pr/128', state: 'open', isDraft: false, author: { login: 'sam-okafor', avatarUrl: null }, sourceBranch: 'feat/join-expiry', targetBranch: 'main', headSha: 'a1b2c3d', baseSha: 'd4e5f6a', fileSummary: { added: 1, modified: 3, removed: 0, renamed: 0, additions: 84, deletions: 12, total: 4 }, createdAt: at, updatedAt: at, checksState: 'success', closedAt: null, mergedAt: null, lastSyncedAt: at }

function ReviewCards() {
  const cards: ReviewRequest[] = [
    request,
    { ...request, id: 'draft', isDraft: true, checksState: 'pending' },
    { ...request, id: 'long', title: long, sourceBranch: unbroken, checksState: 'failure', state: 'merged' },
    { ...request, id: 'closed', state: 'closed', checksState: null },
  ]
  return <MemoryRouter><div className="gallery-wide">{cards.map((card) => <ReviewRequestCard key={card.id} request={card} to="/" />)}</div></MemoryRouter>
}

function check(name: string, status: CheckStatus, required = false): PullRequestCheck {
  const running = status === 'queued' || status === 'in_progress'
  return { name, source: 'CI', status, required, startedAt: status === 'queued' ? null : at, completedAt: running ? null : '2026-06-14T09:32:14.000Z', url: 'https://example.com/checks', description: '', checkRunId: null, workflowRunId: null, jobId: null, conclusion: null, output: { title: '', summary: '', text: '' } }
}

const allowed = { allowed: true, reason: null }
const status: PullRequestStatus = { state: 'open', isDraft: false, headSha: 'a1b2c3d', sourceBranch: 'feat/join-expiry', targetBranch: 'main', mergeable: 'mergeable', mergeState: 'clean', reviewDecision: null, checksState: 'failure', checksTruncated: false, checks: [], mergeMethods: ['squash'], mergeMessages: { merge: { title: '', message: '' }, squash: { title: '', message: '' } }, githubLogin: 'alex-morgan', actions: { merge: allowed, close: allowed, reopen: allowed }, permissions: { missing: [], grant: [], fixedBy: null, url: null, account: 'acme-labs' }, stale: false }

function PrChecks() {
  return <div className="gallery-wide">
    <PullRequestChecks requestUrl={request.url} status={{ ...status, checks: [check('Lint and build', 'success', true), check('Unit tests', 'failure', true), check(long, 'cancelled'), check('Deploy preview', 'skipped')], checksTruncated: true }} />
    <PullRequestChecks requestUrl={request.url} status={{ ...status, checksState: 'success', checks: [check('Lint and build', 'success', true), check('Advisory scan', 'neutral')] }} />
    <PullRequestChecks requestUrl={request.url} status={{ ...status, checksState: null, checks: [] }} />
  </div>
}

const release = { tag: 'v1.3.0', version: '1.3.0', notes: `### Features\n- Pull request checks\n- ${long}\n\n### Database changes\n- One new migration`, url: 'https://example.com/release', publishedAt: at, hasMigrations: true, breaking: true }
const update: UpdateInfo = { currentVersion: '1.2.0', enabled: true, latest: release, releases: [release], releasesUrl: 'https://example.com/releases', updateAvailable: true, canUpdate: true, blockedReason: null, manualSteps: [], checkError: null }

function UpdateDialogs() {
  const [open, setOpen] = useState(false)
  return <>
    <Button variant="outline" onClick={() => setOpen(true)}>Open update dialog</Button>
    <UpdateDialog info={update} workspaceId="w" open={open} onOpenChange={setOpen} />
  </>
}

export const compositeStories = { 'approval-card': ApprovalCards, 'review-card': ReviewCards, 'pr-checks': PrChecks, 'update-dialog': UpdateDialogs }
