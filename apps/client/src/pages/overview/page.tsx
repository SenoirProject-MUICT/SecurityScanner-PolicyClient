import { useEffect, useMemo, useState } from 'react'
import dayjs, { type Dayjs } from 'dayjs'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { Area, AreaChart, CartesianGrid, Cell, Line, Pie, PieChart, XAxis, YAxis } from 'recharts'
import { Activity, ArrowRight, CalendarPlus, ClipboardCheck, FileText, Plus, ShieldCheck, UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { GettingStarted, GettingStartedLoading, SetupNextStep } from '@/components/getting-started'
import type { PolicyStarter } from '@/constants/policy-starters'
import { PolicyStatusBadge } from '@/components/policy-status-badge'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { PolicySchedule } from '@/components/policy-schedule'
import { SectionHeading } from '@/components/app-shell'
import { usePolicies } from '@/libs/policies/hooks'
import { wasWorkspaceEmpty } from '@/libs/policies/empty-workspace'
import { readApprovalBanner, rememberApprovalBanner } from '@/libs/policies/overview-cards'
import { useAuth } from '@/stores/auth-store'
import { useLabels } from '@/libs/labels/hooks'
import { useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { canChangePolicyStatus, canCreatePolicy, canManageMembers } from '@/libs/workspaces/permissions'
import { getPolicyLifecycle, type PolicyActivityType, type PolicyDraftInput } from '@/libs/policies'
import { toast } from 'sonner'
import { PolicyLabelBadge } from '@/components/policy-label-badge'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'

const activityConfig = {
  added: { label: 'Added', theme: { light: '#568666', dark: '#91c99d' } },
  removed: { label: 'Removed', theme: { light: '#bd6c62', dark: '#e69a8e' } },
  draft: { label: 'Draft', theme: { light: '#c4a46f', dark: '#e0c17e' } },
  scheduled: { label: 'Scheduled', theme: { light: '#7896b6', dark: '#a8c8e8' } },
  total: { label: 'Total policies', theme: { light: '#3e6590', dark: '#9fc3ed' } },
} satisfies ChartConfig
const statusConfig = {
  active: { label: 'Active', theme: { light: '#568666', dark: '#91c99d' } },
  scheduled: { label: 'Scheduled', theme: { light: '#7896b6', dark: '#a8c8e8' } },
  pending: { label: 'Pending approval', theme: { light: '#8a7bb0', dark: '#bfb1e3' } },
  rejected: { label: 'Rejected', theme: { light: '#bd6c62', dark: '#e69a8e' } },
  inactive: { label: 'Inactive', theme: { light: '#c5cfca', dark: '#84958a' } },
  draft: { label: 'Draft', theme: { light: '#c4a46f', dark: '#e0c17e' } },
} satisfies ChartConfig

export function OverviewPage() {
  const { policies, activity, isLoading, error, refetch, create } = usePolicies()
  const { user } = useAuth()
  const { labels, isLoading: labelsLoading, error: labelsError, refetch: refetchLabels } = useLabels()
  const { workspaces, selectedWorkspaceId } = useWorkspaces()
  const { role } = useWorkspaceRole()
  const canCreate = canCreatePolicy(role)
  const isOwner = canManageMembers(role)
  const canReview = canChangePolicyStatus(role)
  const navigate = useWorkspaceNavigate()
  const [editorOpen, setEditorOpen] = useState(false)
  const [starter, setStarter] = useState<PolicyStarter>()
  const [activityRange, setActivityRange] = useState('7')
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
  const addedToday = policies.filter((policy) => dayjs(policy.createdAt).isSame(now, 'day')).length
  const activeCount = policies.filter((policy) => getPolicyLifecycle(policy) === 'active').length
  const scheduledCount = policies.filter((policy) => getPolicyLifecycle(policy) === 'scheduled').length
  const inactiveCount = policies.filter((policy) => getPolicyLifecycle(policy) === 'inactive').length
  const { reviewEnabled, reviewStatus } = useWorkspaceSettings()
  const draftCount = policies.filter((policy) => getPolicyLifecycle(policy) === 'draft').length
  const pendingCount = policies.filter((policy) => getPolicyLifecycle(policy) === 'pending').length
  const rejectedCount = policies.filter((policy) => getPolicyLifecycle(policy) === 'rejected').length
  // The banner arrives after the policies and settings requests. Hold its place on a repeat visit
  // when it was here last time, with the same count so its wrapped height matches.
  const rememberedPending = readApprovalBanner(user?.id, selectedWorkspaceId)
  const bannerShown = !isLoading && Boolean(reviewEnabled) && pendingCount > 0
  const bannerReserved = !bannerShown && rememberedPending > 0 && (isLoading || reviewStatus === 'loading')
  const bannerPending = bannerShown ? pendingCount : rememberedPending
  useEffect(() => {
    if (!user || isLoading || reviewStatus === 'loading') return
    rememberApprovalBanner(user.id, selectedWorkspaceId, bannerShown ? pendingCount : 0)
  }, [user, isLoading, reviewStatus, bannerShown, pendingCount, selectedWorkspaceId])
  const trend = useMemo(() => buildActivityTrend(policies, activity, Number(activityRange)), [policies, activity, activityRange])
  const activityTotals = trend.reduce((totals, day) => ({ added: totals.added + day.added, removed: totals.removed + day.removed, draft: totals.draft + day.draft, scheduled: totals.scheduled + day.scheduled }), { added: 0, removed: 0, draft: 0, scheduled: 0 })
  const statusData = [{ name: 'active', count: activeCount }, { name: 'scheduled', count: scheduledCount }, ...(reviewEnabled ? [{ name: 'pending', count: pendingCount }, { name: 'rejected', count: rejectedCount }] : []), { name: 'inactive', count: inactiveCount }, { name: 'draft', count: draftCount }]

  async function save(input: PolicyDraftInput, signal?: AbortSignal) {
    try {
      const policy = await create(input)
      const outcome = policy.status === 'pending' ? 'Policy submitted for approval' : policy.status === 'active' ? 'Policy published' : 'Draft saved'
      if (signal?.aborted) {
        // Cancel closed the dialog, but the server already applied the change. Say so instead of hiding it.
        toast.success(`${outcome} before you cancelled`, {
          description: policy.name,
          action: { label: 'Open policy', onClick: () => navigate(`/policies/${policy.id}`) },
        })
        return policy
      }
      setEditorOpen(false)
      toast.success(outcome, { description: policy.name })
      navigate(`/policies/${policy.id}`)
      return policy
    } catch (cause) { toast.error('Could not create policy', { description: getMessage(cause) }); throw cause }
  }

  const workspace = workspaces.find((item) => item.id === selectedWorkspaceId)
  if (!isLoading && error && !policies.length) return <>
    <SectionHeading eyebrow="POLICY INTELLIGENCE" title={`Good ${timeOfDay(now)}, ${firstName(user?.name)}.`} description="We couldn’t load your workspace overview." action={canCreate && <Button className="primary-action" onClick={() => setEditorOpen(true)}><Plus data-icon="inline-start" /> Create policy</Button>} />
    <section className="page-empty" role="alert">
      <h1>Could not load overview</h1>
      <p>{error}</p>
      <Button variant="outline" onClick={() => { void refetch(); void refetchLabels() }}>Try again</Button>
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
    <GettingStarted workspaceName={workspace?.name ?? 'your workspace'} isOwner={isOwner} canCreate={canCreate} onCreatePolicy={(next) => { setStarter(next); setEditorOpen(true) }} onNavigate={navigate} />
    <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} starter={starter} />
  </>

  const recent = [...policies].slice(0, 5)
  return <>
    {(isLoading || labelsLoading) && <p className="sr-only" role="status">Loading your policy workspace</p>}
    <SectionHeading eyebrow="POLICY INTELLIGENCE" title={`Good ${timeOfDay(now)}, ${firstName(user?.name)}.`} description={isLoading ? 'Getting your policy workspace ready.' : `${policies.length} ${policies.length === 1 ? 'policy' : 'policies'} in your library · ${activeCount} currently active.`} action={canCreate && <Button className="primary-action" onClick={() => setEditorOpen(true)}><Plus data-icon="inline-start" /> Create policy</Button>} />
    {error && <div className="page-alert" role="alert"><span>{error}</span><Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></div>}
    {!error && <SetupNextStep isOwner={isOwner} onNavigate={navigate} />}
    {(bannerShown || bannerReserved) && <div className="approval-banner" role={bannerShown ? 'status' : undefined} aria-hidden={bannerReserved || undefined}><ClipboardCheck aria-hidden="true" /><span><strong>{bannerPending} {bannerPending === 1 ? 'policy is' : 'policies are'} waiting for approval.</strong> {canReview ? 'Review them before they apply to AI checks.' : 'A security admin or the workspace owner will review them.'}</span><Button variant="outline" size="sm" disabled={bannerReserved || undefined} onClick={() => navigate('/policies?status=pending')}>{canReview ? 'Review' : 'View'} <ArrowRight data-icon="inline-end" /></Button></div>}
    <section className="dashboard-stats" aria-label="Policy activity">
      <Metric icon={<FileText />} label="Total policies" value={policies.length} note="Across your library" isLoading={isLoading} />
      <Metric icon={<CalendarPlus />} label="Added today" value={addedToday} note="New policies today" isLoading={isLoading} />
      <Metric icon={<ShieldCheck />} label="Currently active" value={activeCount} note="In their effective dates" isLoading={isLoading} />
      <Metric icon={<UsersRound />} label="Created by you" value={policies.filter((policy) => policy.ownerId === user?.id).length} note={user?.name ?? 'Your account'} isLoading={isLoading} />
    </section>
    <section className="dashboard-lower-grid">
      <Card className="recent-card"><CardHeader className="dashboard-card-heading"><div><CardTitle>Recently updated</CardTitle><CardDescription>The latest changes from your team</CardDescription></div><Button variant="outline" size="sm" onClick={() => navigate('/policies')}>View all <ArrowRight data-icon="inline-end" /></Button></CardHeader><CardContent>{isLoading ? <LoadingStatus className="dashboard-policy-list" label="Loading recent policies" announce={false}>{[0, 1, 2].map((item) => <div className="dashboard-policy-skeleton" key={item}><Skeleton className="loading-row-copy" /><Skeleton className="loading-row-badge" /></div>)}</LoadingStatus> : recent.length ? <div className="dashboard-policy-list">{recent.map((policy) => <button className="dashboard-policy-row" key={policy.id} onClick={() => navigate(`/policies/${policy.id}`)}><span className="dashboard-policy-main"><strong>{policy.name}</strong><span><UsersRound /> {policy.createdBy} <i /> {formatRelative(policy.updatedAt)}</span></span><div className="dashboard-policy-tags">{policy.labels.slice(0, 2).map((label) => <PolicyLabelBadge label={label} key={label} />)}</div><PolicyStatusBadge policy={policy} /><ArrowRight className="dashboard-row-arrow" /></button>)}</div> : <div className="dashboard-empty"><FileText /><strong>No policies yet</strong><span>{canCreate ? 'Create a policy or ask the assistant for a draft.' : 'Policies that this workspace’s security admins and owner add will appear here.'}</span>{canCreate && <Button variant="outline" onClick={() => setEditorOpen(true)}>Create your first policy</Button>}</div>}</CardContent></Card>
      <Card className="label-summary-card"><CardHeader className="dashboard-card-heading"><div><CardTitle>Labels</CardTitle><CardDescription>Organize policies your way</CardDescription></div></CardHeader><CardContent>{labelsLoading ? <div className="label-cloud label-cloud-loading">{[0, 1, 2, 3].map((item) => <Skeleton className="loading-label" key={item} />)}</div> : labelsError && !labels.length ? <div className="labels-empty" role="alert"><p>Could not load labels.</p><Button variant="outline" size="sm" onClick={() => void refetchLabels()}>Try again</Button></div> : labels.length ? <div className="label-cloud">{labels.slice(0, 12).map((label) => <button className="label-cloud-item" key={label} onClick={() => navigate(`/policies?label=${encodeURIComponent(label)}`)}><PolicyLabelBadge label={label} /><span>{policies.filter((policy) => policy.labels.includes(label)).length}</span></button>)}</div> : <p className="labels-empty">Create reusable labels, then assign them to policies.</p>}<Button className="subtle-action" variant="ghost" onClick={() => navigate('/labels')}>Manage labels <ArrowRight data-icon="inline-end" /></Button></CardContent></Card>
    </section>
    <PolicySchedule isLoading={isLoading} announceLoading={false} />
    <section className="dashboard-charts">
      <Card className="dashboard-chart-card trend-card"><CardHeader className="dashboard-card-heading"><div><CardTitle>Policy activity</CardTitle><CardDescription>Changes across your policy library</CardDescription></div><select aria-label="Policy activity date range" className="chart-range-select" value={activityRange} onChange={(event) => setActivityRange(event.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select></CardHeader><CardContent><ChartContainer config={activityConfig} className="trend-chart"><AreaChart accessibilityLayer aria-label="Policy activity by day. Use the left and right arrow keys to read each day." data={trend} margin={{ left: 0, right: 8, top: 10, bottom: 0 }}><CartesianGrid vertical={false} strokeDasharray="3 4" /><XAxis dataKey="day" axisLine={false} tickLine={false} tickMargin={10} minTickGap={24} /><YAxis yAxisId="events" hide allowDecimals={false} /><YAxis yAxisId="total" hide orientation="right" allowDecimals={false} /><ChartTooltip cursor={false} content={<ChartTooltipContent indicator="line" />} />{(['added', 'removed', 'draft', 'scheduled'] as const).map((type) => <Area key={type} yAxisId="events" dataKey={type} name={activityConfig[type].label} type="monotone" stackId="activity" stroke={`var(--color-${type})`} fill={`var(--color-${type})`} fillOpacity={0.15} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />)}<Line yAxisId="total" dataKey="total" name="Total policies" type="monotone" stroke="var(--color-total)" strokeWidth={2.5} dot={false} activeDot={{ r: 4 }} /></AreaChart></ChartContainer><div className="trend-summary activity-summary"><span className="activity-legend">{(['added', 'removed', 'draft', 'scheduled'] as const).map((type) => <span key={type}><i className={`activity-dot activity-dot-${type}`} />{activityConfig[type].label} <strong>{activityTotals[type]}</strong></span>)}<span><i className="activity-dot activity-dot-total" />Total <strong>{policies.length}</strong></span></span><span><Activity /> {activityTotals.added + activityTotals.removed + activityTotals.draft + activityTotals.scheduled} events</span></div></CardContent></Card>
      <Card className="dashboard-chart-card status-card"><CardHeader className="dashboard-card-heading"><div><CardTitle>Current status</CardTitle><CardDescription>How your library is set up today</CardDescription></div></CardHeader><CardContent><div className="status-chart-wrap"><ChartContainer config={statusConfig} className="status-chart"><PieChart accessibilityLayer={false}><ChartTooltip content={<ChartTooltipContent hideLabel />} /><Pie rootTabIndex={-1} data={statusData} dataKey="count" nameKey="name" innerRadius={52} outerRadius={68} startAngle={90} endAngle={-270} strokeWidth={2}>{statusData.map((entry) => <Cell key={entry.name} fill={`var(--color-${entry.name})`} />)}</Pie></PieChart></ChartContainer><div className="status-chart-center"><strong>{isLoading ? '—' : policies.length}</strong><span>policies</span></div></div><div className="status-legend"><StatusLegend label="Active" count={activeCount} color="active" /><StatusLegend label="Scheduled" count={scheduledCount} color="scheduled" />{reviewEnabled && <><StatusLegend label="Pending" count={pendingCount} color="pending" /><StatusLegend label="Rejected" count={rejectedCount} color="rejected" /></>}<StatusLegend label="Inactive" count={inactiveCount} color="inactive" /><StatusLegend label="Draft" count={draftCount} color="draft" /></div><div className="status-note"><span>Active policies currently in effect</span><strong>{activeCount} <small>of {policies.length}</small></strong></div></CardContent></Card>
    </section>
    <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} />
  </>
}

function Metric({ icon, label, value, note, isLoading }: { icon: React.ReactNode; label: string; value: string | number; note: string; isLoading: boolean }) { return <Card className="dashboard-metric"><CardContent><span className="metric-symbol">{icon}</span><span className="metric-label">{label}</span><strong className="metric-value">{isLoading ? <Skeleton className="loading-metric-value" /> : value}</strong><span className="metric-note">{isLoading ? <Skeleton className="loading-metric-note" /> : note}</span></CardContent></Card> }
function StatusLegend({ label, count, color }: { label: string; count: number; color: string }) { return <div className="status-legend-row"><span className={`legend-dot legend-${color}`} /><span>{label}</span><strong>{count}</strong></div> }
function buildActivityTrend(policies: ReturnType<typeof usePolicies>['policies'], activity: ReturnType<typeof usePolicies>['activity'], rangeDays: number) {
  const now = new Date()
  const start = new Date(now); start.setDate(now.getDate() - (rangeDays - 1)); start.setHours(0, 0, 0, 0)
  const effectiveActivity = [...activity]
  const hasEvent = (id: string, type: PolicyActivityType) => activity.some((event) => event.policyId === id && event.type === type)
  for (const policy of policies) {
    if (!hasEvent(policy.id, 'added')) effectiveActivity.push({ id: `legacy-added-${policy.id}`, workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type: 'added', occurredAt: policy.createdAt })
    if (policy.status === 'draft' && !hasEvent(policy.id, 'draft')) effectiveActivity.push({ id: `legacy-draft-${policy.id}`, workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type: 'draft', occurredAt: policy.updatedAt })
    if (getPolicyLifecycle(policy) === 'scheduled' && !hasEvent(policy.id, 'scheduled')) effectiveActivity.push({ id: `legacy-scheduled-${policy.id}`, workspaceId: policy.workspaceId, policyId: policy.id, policyName: policy.name, type: 'scheduled', occurredAt: policy.updatedAt })
  }
  return Array.from({ length: rangeDays }, (_, index) => {
    const date = new Date(start); date.setDate(start.getDate() + index)
    const key = dateKey(date)
    const daily = effectiveActivity.filter((event) => dateKey(new Date(event.occurredAt)) === key)
    const label = rangeDays <= 7 ? new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(date) : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date)
    const laterEvents = effectiveActivity.filter((event) => dateKey(new Date(event.occurredAt)) > key)
    const total = Math.max(0, policies.length - laterEvents.filter((event) => event.type === 'added').length + laterEvents.filter((event) => event.type === 'removed').length)
    return { day: label, added: daily.filter((event) => event.type === 'added').length, removed: daily.filter((event) => event.type === 'removed').length, draft: daily.filter((event) => event.type === 'draft').length, scheduled: daily.filter((event) => event.type === 'scheduled').length, total }
  })
}
function dateKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
function firstName(name?: string) { return name?.trim().split(/\s+/)[0] || 'there' }
function timeOfDay(date: Dayjs) { const hour = date.hour(); return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : 'evening' }
function formatRelative(value: string) { const days = Math.floor((Date.now() - new Date(value).getTime()) / 86400000); return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago` }
function getMessage(error: unknown) { return error instanceof Error ? error.message : 'Please try again.' }
