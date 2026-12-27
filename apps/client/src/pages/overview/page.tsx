import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import dayjs, { type Dayjs } from 'dayjs'
import { CalendarClock, Check, ChevronRight, CircleCheck, CircleDashed, CircleMinus, CircleX, ClipboardCheck, Clock, FileText, GitPullRequest, Mail, Pencil, Plus, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { StarterPolicyPicker } from '@/components/starter-policy-picker'
import { GettingStarted, GettingStartedLoading } from '@/components/getting-started'
import { PolicyStatusBadge } from '@/components/policy-status-badge'
import type { PolicyStarter } from '@/constants/policy-starters'
import { useWorkspaceNavigate, withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceMembers, useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { canChangePolicyStatus, canCreatePolicy, canManageMembers } from '@/libs/workspaces/permissions'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { usePolicies } from '@/libs/policies/hooks'
import { wasWorkspaceEmpty } from '@/libs/policies/empty-workspace'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { readOverviewSectionCounts, rememberOverviewSectionCounts } from '@/libs/policies/overview-cards'
import { useAuth } from '@/stores/auth-store'
import { getPolicyLifecycle, type Policy, type PolicyActivity, type PolicyActivityType, type PolicyDraftInput } from '@/libs/policies'
import { countAttentionPullRequests } from '@/libs/repositories/attention'
import { useRepositoryConnections, useReviewRequests } from '@/libs/repositories/hooks'
import { type ChecksState } from '@/libs/repositories'
import { buildActivityModel, type ActivityModel } from './activity-model'
import { buildAttentionItems, buildComingUp, buildStatusRows, failedSyncRepositoryCount, localDateKey, sortOpenPullRequests, type AttentionKey, type LifecycleStatus, type PolicySummary } from './overview-model'
import { PolicyChangesChart } from './policy-changes-chart'
import './page.css'
import { displayWorkspaceName } from '@/libs/workspaces'

const PERIODS = [7, 30, 90] as const
type PeriodDays = (typeof PERIODS)[number]

const statusIcons: Record<LifecycleStatus, typeof Check> = {
  active: CircleCheck,
  pending: Clock,
  draft: CircleDashed,
  rejected: CircleX,
  inactive: CircleMinus,
  scheduled: CalendarClock,
}

export function OverviewPage() {
  const { policies, activity, isLoading, error, refetch, create } = usePolicies()
  const { user } = useAuth()
  const { workspaces, selectedWorkspaceId } = useWorkspaces()
  const workspace = workspaces.find((item) => item.id === selectedWorkspaceId)
  const workspaceId = selectedWorkspaceId ?? ''
  const { role } = useWorkspaceRole()
  const canCreate = canCreatePolicy(role)
  const isOwner = canManageMembers(role)
  const canReview = canChangePolicyStatus(role)
  const navigate = useWorkspaceNavigate()
  const [editorOpen, setEditorOpen] = useState(false)
  const [starter, setStarter] = useState<PolicyStarter>()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [showAllAttention, setShowAllAttention] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const periodParam = Number(searchParams.get('period'))
  const periodDays: PeriodDays = periodParam === 30 || periodParam === 90 ? periodParam : 7
  const { reviewEnabled, reviewStatus } = useWorkspaceSettings()
  const reviewOn = Boolean(reviewEnabled)
  const { members, isLoading: membersLoading, error: membersError, refetch: refetchMembers } = useWorkspaceMembers()
  const { connections, isLoading: connectionsLoading, error: connectionsError, refetch: refetchConnections } = useRepositoryConnections()
  const { requests: openRequests, isLoading: requestsLoading, error: requestsError, refetch: refetchRequests } = useReviewRequests({ repositoryId: null, state: 'open' })

  // The sidebar's "Use an example" asks for the starter choices. With no policies and no history the
  // getting-started list answers it; once the workspace has history (a deleted policy keeps it) this
  // is the dashboard, which offers the starter picker instead.
  const wantsExamples = searchParams.get('examples') === '1'
  const dashboardShown = !isLoading && !error && (policies.length > 0 || activity.length > 0)
  useEffect(() => {
    if (!wantsExamples || !dashboardShown) return
    if (canCreate) setPickerOpen(true)
    setSearchParams((current) => { const next = new URLSearchParams(current); next.delete('examples'); return next }, { replace: true })
  }, [wantsExamples, dashboardShown, canCreate, setSearchParams])

  const [now, setNow] = useState(() => dayjs())
  useEffect(() => {
    const refreshClock = () => setNow(dayjs())
    const interval = window.setInterval(refreshClock, 30_000)
    window.addEventListener('focus', refreshClock)
    document.addEventListener('visibilitychange', refreshClock)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshClock)
      document.removeEventListener('visibilitychange', refreshClock)
    }
  }, [])
  const nowDate = useMemo(() => now.toDate(), [now])
  const todayKey = localDateKey(nowDate)

  const summaries = useMemo<PolicySummary[]>(() => policies.map((policy) => ({
    id: policy.id,
    name: policy.name,
    lifecycle: getPolicyLifecycle(policy, nowDate),
    effectiveFrom: policy.effectiveFrom,
    effectiveUntil: policy.effectiveUntil,
    ownerId: policy.ownerId,
    createdBy: policy.createdBy,
    updatedAt: policy.updatedAt,
    submittedAt: policy.submittedAt,
  })), [policies, nowDate])

  const effectiveActivity = useMemo(() => withLegacyActivity(policies, activity, nowDate), [policies, activity, nowDate])
  const activityModel = useMemo(() => buildActivityModel(effectiveActivity, { rangeDays: periodDays, now: nowDate }), [effectiveActivity, periodDays, nowDate])

  const activeCount = summaries.filter((policy) => policy.lifecycle === 'active').length
  const pendingPolicies = summaries.filter((policy) => policy.lifecycle === 'pending')
  const pendingCount = pendingPolicies.length
  const draftPolicies = summaries.filter((policy) => policy.lifecycle === 'draft')
  const draftCount = draftPolicies.length
  const rejectedOwnCount = summaries.filter((policy) => policy.lifecycle === 'rejected' && policy.ownerId === user?.id).length
  const draftOwnCount = draftPolicies.filter((policy) => policy.ownerId === user?.id).length
  const statusRows = buildStatusRows(summaries, reviewOn)
  const comingUp = buildComingUp(summaries, todayKey, 30)
  const comingUpSoon = buildComingUp(summaries, todayKey, 7)
  const upcomingSoonCount = new Set(comingUpSoon.map((event) => event.policyId)).size
  const sortedRequests = sortOpenPullRequests(openRequests)
  const failingPullRequests = countAttentionPullRequests(openRequests)
  const hasGithub = connections.length > 0
  const showPullRequestStat = hasGithub
  const failedSyncRepositories = failedSyncRepositoryCount(connections)
  const invitedCount = members.filter((member) => member.status === 'invited').length

  const oldestPendingAt = pendingPolicies.reduce((oldest, policy) => {
    const at = Date.parse(policy.submittedAt ?? policy.updatedAt)
    return Number.isNaN(at) ? oldest : oldest === 0 ? at : Math.min(oldest, at)
  }, 0)
  const oldestPendingDays = oldestPendingAt ? Math.max(0, Math.floor((now.valueOf() - oldestPendingAt) / 86_400_000)) : 0

  const attentionItems = buildAttentionItems({
    reviewEnabled: reviewOn,
    pendingCount: reviewOn ? pendingCount : 0,
    rejectedOwnCount: reviewOn ? rejectedOwnCount : 0,
    draftOwnCount,
    upcomingSoonCount,
    failingPullRequests: hasGithub ? failingPullRequests : 0,
    failedSyncRepositories: hasGithub ? failedSyncRepositories : 0,
    invitedCount,
    canSeeInvitations: isOwner,
  }).map((item) => ({ ...item, ...attentionCopy(item.key, canReview, workspaceId) }))

  const attentionLoading = isLoading || membersLoading || reviewStatus === 'loading' || connectionsLoading || requestsLoading
  const attentionError = Boolean(membersError || connectionsError || requestsError)
  const reviewLoading = connectionsLoading || requestsLoading
  const reviewError = Boolean(connectionsError || requestsError)

  const recent = policies.slice(0, 5)
  const rememberedCounts = readOverviewSectionCounts(user?.id, selectedWorkspaceId)
  useEffect(() => {
    if (!user || !selectedWorkspaceId) return
    const next = { ...readOverviewSectionCounts(user.id, selectedWorkspaceId) }
    if (!attentionLoading && !attentionError) next.attention = attentionItems.length
    if (!isLoading && reviewStatus !== 'loading') next.status = statusRows.length
    if (!isLoading) {
      next.coming = comingUp.length
      next.recent = recent.length
    }
    rememberOverviewSectionCounts(user.id, selectedWorkspaceId, next)
  }, [user, selectedWorkspaceId, attentionLoading, attentionError, attentionItems.length, isLoading, reviewStatus, statusRows.length, comingUp.length, recent.length])
  const pendingLabel = pendingCount > 0
    ? oldestPendingDays === 0 ? 'oldest today' : `oldest ${oldestPendingDays} ${oldestPendingDays === 1 ? 'day' : 'days'}`
    : 'Nothing waiting'

  function changePeriod(days: PeriodDays) {
    const next = new URLSearchParams(searchParams)
    next.set('period', String(days))
    setSearchParams(next, { replace: true })
  }

  async function save(input: PolicyDraftInput, signal?: AbortSignal) {
    try {
      const policy = await create(input)
      const outcome = policy.status === 'pending' ? 'Policy submitted for approval' : policy.status === 'active' ? 'Policy published' : 'Draft saved'
      if (signal?.aborted) {
        // Cancel closed the dialog, but the server already applied the change. Say so instead of hiding it.
        toast.success(`${outcome} before you cancelled`, {
          description: formatPolicyDisplayName(policy.name),
          action: { label: 'Open policy', onClick: () => navigate(`/policies/${policy.id}`) },
        })
        return policy
      }
      setEditorOpen(false)
      toast.success(outcome, { description: formatPolicyDisplayName(policy.name) })
      navigate(`/policies/${policy.id}`)
      return policy
    } catch (cause) { toast.error('Could not create policy', { description: getMessage(cause) }); throw cause }
  }

  const greeting = `Good ${timeOfDay(now)}, ${firstName(user?.name)}.`
  const description = isLoading
    ? 'Getting your policy workspace ready.'
    : `${policies.length} ${policies.length === 1 ? 'policy' : 'policies'} in ${workspace ? displayWorkspaceName(workspace.name) : 'your workspace'}. ${activeCount} ${activeCount === 1 ? 'applies' : 'apply'} to AI checks right now.`

  const header = (descriptionText: string) => <header className="ov-header">
    <div className="ov-header-copy">
      <h1>{greeting}</h1>
      <p>{descriptionText}</p>
    </div>
    <div className="ov-header-actions">
      <PeriodControl value={periodDays} onChange={changePeriod} />
      {canCreate && <span className="section-heading ov-create-wrap">
        <Button size="page" className="primary-action ov-create" aria-label="Create policy" onClick={() => { setStarter(undefined); setEditorOpen(true) }}><Plus aria-hidden="true" data-icon="inline-start" /><span className="ov-create-label">Create policy</span></Button>
      </span>}
    </div>
  </header>

  if (!isLoading && error && !policies.length) return <>
    {header('We couldn’t load your workspace overview.')}
    <section className="page-empty" role="alert">
      <h1>Could not load overview</h1>
      <p>{error}</p>
      <Button variant="outline" onClick={() => void refetch()}>Try again</Button>
    </section>
    <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} />
  </>
  // Every branch keeps the one editor: it reads the policy list through useLabels, so mounting a new
  // one on the error screen would fetch again and swap that screen straight back to loading.
  if (isLoading && user && wasWorkspaceEmpty(user.id, selectedWorkspaceId)) return <>
    <GettingStartedLoading />
    <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} />
  </>
  // Nothing has happened here yet, so a dashboard would be all zeros.
  if (!isLoading && !error && !policies.length && !activity.length) return <>
    <GettingStarted workspaceName={workspace ? displayWorkspaceName(workspace.name) : 'your workspace'} isOwner={isOwner} canCreate={canCreate} onCreatePolicy={(next) => { setStarter(next); setEditorOpen(true) }} onNavigate={navigate} />
    <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} starter={starter} />
  </>

  return <>
    <div className="overview-page">
    {isLoading && <p className="sr-only" role="status">Loading your policy workspace</p>}
    {header(description)}
    {error && <div className="page-alert" role="alert"><span>{error}</span><Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></div>}
    <div className="ov-layout">
      <div className="ov-main">
        <section className="ov-stats" aria-label="Workspace numbers" style={{ '--ov-stat-count': showPullRequestStat ? 4 : 3 } as CSSProperties}>
          <StatCell
            stat="applying"
            to={withWorkspaceId('/policies?status=active', workspaceId)}
            label="Applying now"
            value={activeCount}
            note={<>of {policies.length} {policies.length === 1 ? 'policy' : 'policies'}</>}
            loading={isLoading}
          />
          {reviewOn
            ? <StatCell
              stat="waiting"
              to={withWorkspaceId('/policies?status=pending', workspaceId)}
              label="Waiting for approval"
              value={pendingCount}
              note={pendingCount > 0 ? <>oldest <b>{oldestPendingLabel(pendingLabel)}</b></> : 'Nothing waiting'}
              loading={isLoading || reviewStatus === 'loading'}
            />
            : <StatCell
              stat="drafts"
              to={withWorkspaceId('/policies?status=draft', workspaceId)}
              label="Drafts"
              value={draftCount}
              note={draftCount > 0 ? 'Saved, not published' : 'No drafts'}
              loading={isLoading || reviewStatus === 'loading'}
            />}
          <StatCell
            stat="changes"
            to={withWorkspaceId('/policies', workspaceId)}
            label={`Changes, last ${periodDays} days`}
            value={activityModel.total}
            note={activityDeltaNote(activityModel)}
            loading={isLoading}
          />
          {showPullRequestStat && <StatCell
            stat="prs"
            to={withWorkspaceId('/repositories', workspaceId)}
            label="Open pull requests"
            value={sortedRequests.length}
            note={requestsLoading || connectionsLoading ? 'Checking checks' : requestNote(sortedRequests, failingPullRequests)}
            loading={requestsLoading || connectionsLoading}
          />}
        </section>

        <section id="policy-changes" className="ov-section ov-changes" aria-labelledby="ov-changes-title">
          <SectionHead
            id="ov-changes-title"
            title="Policy changes"
            sub="Policies added, removed, saved as draft or scheduled, per day"
            aside={isLoading
              ? <span data-slot="skeleton" className="ov-skel ov-skel-busiest" aria-hidden="true" />
              : activityModel.busiest ? <p className="ov-busiest">Busiest day: <strong>{activityModel.busiest.fullLabel}, {activityModel.busiest.total} {activityModel.busiest.total === 1 ? 'change' : 'changes'}</strong></p> : null}
          />
          {error && <SectionError onRetry={() => void refetch()} />}
          {isLoading
            ? <div className="ov-chart-skeleton" aria-hidden="true"><span data-slot="skeleton" className="ov-skel ov-skel-legend" /><span data-slot="skeleton" className="ov-skel ov-skel-chart" /><span data-slot="skeleton" className="ov-skel ov-skel-toggle" /></div>
            : <PolicyChangesChart model={activityModel} />}
        </section>

        <section id="policy-status" className="ov-section ov-status" aria-labelledby="ov-status-title">
          <SectionHead id="ov-status-title" title="Where your policies stand" sub={`All ${policies.length} ${policies.length === 1 ? 'policy' : 'policies'}, today`} />
          {error && <SectionError onRetry={() => void refetch()} />}
          {isLoading
            ? <div className="ov-status-list ov-status-skeleton" aria-hidden="true">{Array.from({ length: rememberedCounts.status ?? (reviewOn ? 6 : 4) }, (_, item) => <span data-slot="skeleton" className="ov-skel ov-status-skel-row" key={item} />)}</div>
            : <ul className="ov-status-list">
              {statusRows.map((row) => {
                const Icon = statusIcons[row.status]
                return <li key={row.status}>
                  <Link className="ov-status-row" data-status={row.status} data-count={row.count} to={withWorkspaceId(`/policies?status=${row.status}`, workspaceId)}>
                    <span className="ov-status-name"><Icon aria-hidden="true" /><span>{row.label}<span className="sr-only">: {row.count} of {policies.length}</span></span></span>
                    <span className="ov-status-track" aria-hidden="true"><span className="ov-status-fill" style={{ width: `${row.percent}%` }} /></span>
                    <span className="ov-status-count" aria-hidden="true">{row.count}</span>
                  </Link>
                </li>
              })}
            </ul>}
        </section>

        <section className="ov-section ov-recent" aria-labelledby="ov-recent-title">
          <div className="ov-section-head">
            <h2 id="ov-recent-title">Recently updated</h2>
            <Link className="ov-link" to={withWorkspaceId('/policies', workspaceId)}>All policies</Link>
          </div>
          {error && <SectionError onRetry={() => void refetch()} />}
          {isLoading
            ? <div className="ov-policy-list ov-policy-skeleton" aria-hidden="true">{Array.from({ length: rememberedCounts.recent ?? 3 }, (_, item) => <span data-slot="skeleton" className="ov-skel ov-list-skel-row" key={item} />)}</div>
            : recent.length === 0
              ? <p className="ov-empty-note">No policies yet.</p>
              : <ul className="ov-policy-list">
              {recent.map((policy) => <li key={policy.id}>
                <Link className="ov-policy-row" to={withWorkspaceId(`/policies/${policy.id}`, workspaceId)}>
                  <span className="ov-policy-main"><strong>{formatPolicyDisplayName(policy.name)}</strong><span className="ov-policy-meta">{policy.createdBy} · {formatRelative(policy.updatedAt)}</span></span>
                  <PolicyStatusBadge policy={policy} icon />
                </Link>
              </li>)}
            </ul>}
        </section>
      </div>

      <div className="ov-rail">
        <section className="ov-section ov-attention" aria-labelledby="ov-attention-title">
          <SectionHead id="ov-attention-title" title="Needs attention" />
          {attentionLoading
            ? rememberedCounts.attention === 0
              ? <div className="ov-empty-skeleton" aria-hidden="true"><span data-slot="skeleton" className="ov-skel ov-skel-empty" /></div>
              : <div className="ov-attention-list ov-attention-skeleton" aria-hidden="true">{Array.from({ length: rememberedCounts.attention ?? 3 }, (_, item) => <span data-slot="skeleton" className="ov-skel ov-list-skel-row" key={item} />)}</div>
            : attentionItems.length === 0
              ? <p className="ov-empty-note">Nothing needs you right now.</p>
              : <ul className={`ov-attention-list${showAllAttention ? ' is-expanded' : ''}`}>
                {attentionItems.map((item) => {
                  const Icon = item.icon
                  const content = <>
                    <Icon className="ov-row-icon" aria-hidden="true" />
                    <span className="ov-row-label">{item.label}</span>
                    <span className={`ov-count${item.hot ? ' is-hot' : ''}`}>{item.count}</span>
                    <ChevronRight className="ov-chevron" aria-hidden="true" />
                  </>
                  return <li key={item.key}>{item.href
                    ? <a className="ov-attention-row" href={item.href}>{content}</a>
                    : <Link className="ov-attention-row" to={item.to}>{content}</Link>}
                  </li>
                })}
              </ul>}
          {!attentionLoading && attentionItems.length > 3 && <button type="button" className="ov-attention-more" aria-expanded={showAllAttention} onClick={() => setShowAllAttention((open) => !open)}>{showAllAttention ? 'Show less' : `Show ${attentionItems.length - 3} more`}</button>}
          {!attentionLoading && attentionError && <p className="ov-inline-error" role="alert">Some of this list could not be loaded. <button type="button" onClick={() => { void refetchMembers(); void refetchConnections(); void refetchRequests() }}>Try again</button></p>}
        </section>

        <section id="coming-up" className="ov-section ov-coming" aria-labelledby="ov-coming-title">
          <SectionHead id="ov-coming-title" title="Coming up" sub="Start and end dates in the next 30 days" />
          {error && <SectionError onRetry={() => void refetch()} />}
          {isLoading
            ? rememberedCounts.coming === 0
              ? <div className="ov-empty-skeleton" aria-hidden="true"><span data-slot="skeleton" className="ov-skel ov-skel-empty" /></div>
              : <div className="ov-coming-list ov-coming-skeleton" aria-hidden="true">{Array.from({ length: rememberedCounts.coming ?? 3 }, (_, item) => <span data-slot="skeleton" className="ov-skel ov-list-skel-row" key={item} />)}</div>
            : comingUp.length === 0
              ? <p className="ov-empty-note">No start or end dates in the next 30 days.</p>
              : <ul className="ov-coming-list">
                {comingUp.map((event) => <li key={event.key} className="ov-coming-row">
                  <span className="ov-date">{event.dateLabel}</span>
                  <span className="ov-policy-main"><strong>{formatPolicyDisplayName(event.name)}</strong><span className="ov-policy-meta">{event.detail}</span></span>
                </li>)}
              </ul>}
          {!isLoading && <Link className="ov-link ov-section-link" to={withWorkspaceId('/policies?view=calendar', workspaceId)}>Open the calendar</Link>}
        </section>

        <section className="ov-section ov-review" aria-labelledby="ov-review-title">
          <SectionHead id="ov-review-title" title="Repository" sub="Open pull requests in connected repositories" />
          {reviewLoading
            ? <div className="ov-review-list" aria-hidden="true">{[0, 1, 2].map((item) => <span data-slot="skeleton" className="ov-skel ov-skel-row" key={item} />)}</div>
            : reviewError
              ? <p className="ov-section-error" role="alert">Could not load pull requests. <button type="button" onClick={() => { void refetchConnections(); void refetchRequests() }}>Try again</button></p>
              : !hasGithub
                ? <div className="ov-empty-block">
                  <p className="ov-empty-note">Connect GitHub to see pull requests here.</p>
                  <Button variant="outline" size="sm" nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>Connect GitHub</Button>
                </div>
                : sortedRequests.length === 0
                  ? <p className="ov-empty-note">No open pull requests.</p>
                  : <ul className="ov-review-list">
                    {sortedRequests.slice(0, 3).map((request) => <li key={request.id}>
                      <Link className="ov-policy-row ov-review-row" to={withWorkspaceId(`/repositories/${request.repositoryId}/${request.id}`, workspaceId)}>
                        <span className="ov-policy-main"><strong>{request.title}</strong><span className="ov-policy-meta">{request.repositoryFullName.split('/')[1] ?? request.repositoryFullName} #{request.number}</span></span>
                        <ChecksLabel state={request.checksState} />
                      </Link>
                    </li>)}
                  </ul>}
          {!reviewLoading && !reviewError && hasGithub && sortedRequests.length > 0 && <Link className="ov-link ov-section-link" to={withWorkspaceId('/repositories', workspaceId)}>All pull requests</Link>}
        </section>
      </div>
    </div>
    </div>
    <StarterPolicyPicker open={canCreate && pickerOpen} onOpenChange={setPickerOpen} onSelect={(next) => { setStarter(next); setPickerOpen(false); setEditorOpen(true) }} />
    <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} starter={starter} />
  </>
}

function PeriodControl({ value, onChange }: { value: PeriodDays; onChange: (days: PeriodDays) => void }) {
  const optionsRef = useRef<Array<HTMLButtonElement | null>>([])
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % PERIODS.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + PERIODS.length) % PERIODS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = PERIODS.length - 1
    else return
    event.preventDefault()
    optionsRef.current[next]?.focus()
    onChange(PERIODS[next])
  }
  return <div className="ov-period" role="radiogroup" aria-label="Period">
    {PERIODS.map((days, index) => <button
      key={days}
      ref={(element) => { optionsRef.current[index] = element }}
      type="button"
      role="radio"
      aria-checked={value === days}
      tabIndex={value === days ? 0 : -1}
      className={`ov-period-option${value === days ? ' is-selected' : ''}`}
      onClick={() => onChange(days)}
      onKeyDown={(event) => onKeyDown(event, index)}
    >{days} days</button>)}
  </div>
}

function SectionError({ onRetry }: { onRetry: () => void }) {
  return <p className="ov-section-error" role="alert">Could not refresh this section. <button type="button" onClick={onRetry}>Try again</button></p>
}

function SectionHead({ id, title, sub, aside }: { id: string; title: string; sub?: string; aside?: ReactNode }) {
  return <div className="ov-section-head">
    <div><h2 id={id}>{title}</h2>{sub && <p className="ov-section-sub">{sub}</p>}</div>
    {aside}
  </div>
}

function StatCell({ stat, to, label, value, note, loading }: { stat: string; to: string; label: string; value: number; note: ReactNode; loading: boolean }) {
  return <Link className="ov-stat" data-stat={stat} to={to}>
    <span className="ov-stat-label">{label}</span>
    {loading ? <span data-slot="skeleton" className="ov-skel ov-skel-stat" aria-hidden="true" /> : <strong className="ov-stat-value">{value}</strong>}
    {loading ? <span data-slot="skeleton" className="ov-skel ov-skel-note" aria-hidden="true" /> : <span className="ov-stat-note">{note}</span>}
  </Link>
}

function ChecksLabel({ state }: { state: ChecksState | null }) {
  if (!state) return null
  if (state === 'failure') return <span className="ov-check is-fail"><CircleX aria-hidden="true" />Failing</span>
  if (state === 'success') return <span className="ov-check is-pass"><CircleCheck aria-hidden="true" />Passing</span>
  return <span className="ov-check is-pending"><Clock aria-hidden="true" />Running</span>
}

function attentionCopy(key: AttentionKey, canReview: boolean, workspaceId: string): { icon: typeof Check; label: string; to: string; href?: string } {
  switch (key) {
    case 'approval': return { icon: ClipboardCheck, label: canReview ? 'Waiting for your approval' : 'Waiting for approval', to: withWorkspaceId('/policies?status=pending', workspaceId) }
    case 'changes': return { icon: Pencil, label: 'Your policies with changes requested', to: withWorkspaceId('/policies?status=rejected', workspaceId) }
    case 'drafts': return { icon: FileText, label: 'Your drafts not submitted', to: withWorkspaceId('/policies?status=draft', workspaceId) }
    case 'dates': return { icon: CalendarClock, label: 'Starting or ending in the next 7 days', to: '#coming-up', href: '#coming-up' }
    case 'pull-requests': return { icon: GitPullRequest, label: 'Pull requests with failing checks', to: withWorkspaceId('/repositories', workspaceId) }
    case 'sync': return { icon: RefreshCw, label: 'Repositories that failed to sync', to: withWorkspaceId('/repositories', workspaceId) }
    case 'invitations': return { icon: Mail, label: 'Invitations not accepted', to: withWorkspaceId('/workspace-management?section=members', workspaceId) }
  }
}

function activityDeltaNote(model: ActivityModel) {
  if (model.delta === 0) return <>No change vs the {model.rangeDays} days before</>
  const sign = model.delta > 0 ? '+' : '−'
  return <><b>{sign}{Math.abs(model.delta)}</b> vs the {model.rangeDays} days before</>
}

function requestNote(requests: { checksState: ChecksState | null }[], failing: number) {
  if (failing > 0) return <span className="ov-warn">{failing} {failing === 1 ? 'failing check' : 'failing checks'}</span>
  const pending = requests.filter((request) => request.checksState === 'pending').length
  if (pending > 0) return <>{pending} running {pending === 1 ? 'check' : 'checks'}</>
  return <>All checks passing</>
}

function oldestPendingLabel(text: string) {
  return text.replace(/^oldest /, '')
}

function withLegacyActivity(policies: Policy[], activity: PolicyActivity[], at: Date): PolicyActivity[] {
  const effectiveActivity = [...activity]
  const hasEvent = (id: string, type: PolicyActivityType) => activity.some((event) => event.policyId === id && event.type === type)
  for (const policy of policies) {
    if (!hasEvent(policy.id, 'added')) effectiveActivity.push({ id: `legacy-added-${policy.id}`, workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type: 'added', occurredAt: policy.createdAt })
    if (policy.status === 'draft' && !hasEvent(policy.id, 'draft')) effectiveActivity.push({ id: `legacy-draft-${policy.id}`, workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type: 'draft', occurredAt: policy.updatedAt })
    if (getPolicyLifecycle(policy, at) === 'scheduled' && !hasEvent(policy.id, 'scheduled')) effectiveActivity.push({ id: `legacy-scheduled-${policy.id}`, workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type: 'scheduled', occurredAt: policy.updatedAt })
  }
  return effectiveActivity
}

function firstName(name?: string) { return name?.trim().split(/\s+/)[0] || 'there' }
function timeOfDay(date: Dayjs) { const hour = date.hour(); return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : 'evening' }
function formatRelative(value: string) { const days = Math.floor((Date.now() - new Date(value).getTime()) / 86400000); return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago` }
function getMessage(error: unknown) { return error instanceof Error ? error.message : 'Please try again.' }
