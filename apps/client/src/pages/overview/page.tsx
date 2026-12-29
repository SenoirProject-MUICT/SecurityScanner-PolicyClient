import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import i18n from '@/libs/i18n'
import dayjs, { type Dayjs } from 'dayjs'
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CalendarDays,
  ChartColumn,
  ChevronRight,
  CircleAlert,
  CircleDot,
  ClipboardCheck,
  History,
  KeyRound,
  Link2,
  OctagonX,
  Pencil,
  Plus,
  Power,
  PowerOff,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldOff,
  ShieldQuestion,
  Tag,
  TriangleAlert,
  UserPlus,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { DateRangeControl } from '@/components/date-range-control'
import { PolicyEditorDialog } from '@/components/policy-editor-dialog'
import { StarterPolicyPicker } from '@/components/starter-policy-picker'
import { GettingStarted, GettingStartedLoading } from '@/components/getting-started'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { StatusLabel, type StatusKind } from '@/components/status-label'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { TypeSafeLogo } from '@/components/typesafe-logo'
import { GithubIcon } from '@/components/github-icon'
import { CaughtUpIllustration } from '@/components/illustrations/caught-up-illustration'
import { ConnectIllustration } from '@/components/illustrations/connect-illustration'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'
import { ColumnChart } from '@/components/charts/column-chart'
import { ChartLegend } from '@/components/charts/chart-legend'
import { ChartTableToggle } from '@/components/charts/chart-table'
import { BarRows, type BarRow } from '@/components/charts/bar-rows'
import { SplitBar, SplitRows, type SplitRow } from '@/components/charts/split-bar'
import { scanColumns, scanSeries } from '@/components/charts/scan-buckets'
import { formatCount } from '@/components/charts/format'
import type { PolicyStarter } from '@/constants/policy-starters'
import { dayStart, formatRangeWords, shortDay, writeChartRange } from '@/libs/dates'
import { browserTimeZone } from '@/libs/format'
import { useDateRangeParams } from '@/libs/dates/use-date-range-params'
import {
  useOverviewDates,
  useOverviewNow,
  type ImportantChangesBlock,
  type OverviewRepository,
  type PolicyChangeItem,
  type ReviewsWaiting,
} from '@/libs/overview'
import { usePolicies } from '@/libs/policies/hooks'
import { wasWorkspaceEmpty } from '@/libs/policies/empty-workspace'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getPolicyLifecycle, type PolicyDraftInput } from '@/libs/policies'
import { displayWorkspaceName } from '@/libs/workspaces'
import { useWorkspaceNavigate, withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { canConnectGitHub, canCreatePolicy, canRead, canSetUpScanner } from '@/libs/workspaces/permissions'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { useAuth } from '@/stores/auth-store'
import {
  buildEndingMonthTicks,
  buildEndingPolicies,
  buildNeedRows,
  buildPolicyBarParts,
  describeImportantChange,
  formatAgeDays,
  localDateKey,
  policyChangeVerb,
  type ImportantSentencePart,
  type NeedRow,
  type NeedRowKey,
  type PolicySummary,
} from './overview-model'
import './page.css'

const MAX_NEEDS_VISIBLE = 5
const MAX_REPOS_VISIBLE = 5

const NEED_ICONS: Record<NeedRowKey, typeof ShieldQuestion> = {
  reviews: ShieldQuestion,
  scanner: TriangleAlert,
  blocked: OctagonX,
  failed: CircleAlert,
  approve: ClipboardCheck,
  ending: CalendarClock,
  drafts: Pencil,
  invites: UserPlus,
}

const REPO_STATUS_KIND: Record<OverviewRepository['scanner']['status'], StatusKind> = {
  active: 'on',
  needs_attention: 'attn',
  detected_waiting: 'first',
  not_set_up: 'off',
}

const REPO_STATUS_KEY = {
  active: 'overview.repoStatus.active',
  needs_attention: 'overview.repoStatus.needsAttention',
  detected_waiting: 'overview.repoStatus.waitingFirstScan',
  not_set_up: 'overview.repoStatus.noScanner',
} as const

const SEVERITY_KEY = {
  critical: 'overview.severity.critical',
  high: 'overview.severity.high',
  medium: 'overview.severity.medium',
  low: 'overview.severity.low',
} as const

const SEVERITY_TONES = [
  { key: 'critical', tone: 's1' },
  { key: 'high', tone: 's2' },
  { key: 'medium', tone: 's3' },
  { key: 'low', tone: 's4' },
] as const

export function OverviewPage() {
  const { t, i18n: i18nInstance } = useTranslation('policies')
  const { user } = useAuth()
  const { workspaces, selectedWorkspaceId } = useWorkspaces()
  const workspace = workspaces.find((item) => item.id === selectedWorkspaceId)
  const workspaceId = selectedWorkspaceId ?? ''
  const workspaceName = workspace ? displayWorkspaceName(workspace.name) : t('overview.page.yourWorkspace')
  const { role } = useWorkspaceRole()
  const canCreate = canCreatePolicy(role)
  const isOwner = role === 'owner'
  const isReviewer = role === 'reviewer'
  const navigate = useWorkspaceNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [editorOpen, setEditorOpen] = useState(false)
  const [starter, setStarter] = useState<PolicyStarter>()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [showAllNeeds, setShowAllNeeds] = useState(false)

  const {
    policies,
    activity,
    isLoading: policiesLoading,
    error: policiesError,
    refetch: refetchPolicies,
    create,
  } = usePolicies()
  const { reviewEnabled, reviewStatus, refetch: refetchSettings } = useWorkspaceSettings()
  const reviewOn = Boolean(reviewEnabled)

  const timeZone = useMemo(() => browserTimeZone(), [])
  const {
    data: nowData,
    isLoading: nowLoading,
    error: nowError,
    refetch: refetchNow,
  } = useOverviewNow(workspaceId, timeZone)

  const workspaceStartedDate = (() => {
    const started = nowData?.workspace_started_at
    if (!started) return undefined
    const parsed = new Date(started)
    return Number.isNaN(parsed.getTime()) ? undefined : localDateKey(parsed)
  })()

  const { selection, resolved, now: localNow, setSelection } = useDateRangeParams({
    minDay: workspaceStartedDate,
  })

  const datesQuery = useMemo(
    () => ({ from: resolved.from, to: resolved.to, timeZone }),
    [resolved.from, resolved.to, timeZone],
  )
  const {
    data: datesData,
    isLoading: datesLoading,
    isFetching: datesFetching,
    isPlaceholderData: datesIsPlaceholder,
    error: datesError,
    refetch: refetchDates,
  } = useOverviewDates(workspaceId, datesQuery)

  const datesUpdating = datesFetching && datesIsPlaceholder

  // Open the starter picker when the sidebar's "Use an example" links here, then strip ?examples=1 from the URL.
  const wantsExamples = searchParams.get('examples') === '1'
  const dashboardShown = !policiesLoading && !policiesError && (policies.length > 0 || activity.length > 0)
  useEffect(() => {
    if (!wantsExamples || !dashboardShown) return
    const timer = window.setTimeout(() => {
      if (canCreate) setPickerOpen(true)
      setSearchParams((current) => {
        const next = new URLSearchParams(current)
        next.delete('examples')
        return next
      }, { replace: true })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [wantsExamples, dashboardShown, canCreate, setSearchParams])

  const [clock, setClock] = useState(() => dayjs())
  useEffect(() => {
    const refreshClock = () => setClock(dayjs())
    const interval = window.setInterval(refreshClock, 30_000)
    window.addEventListener('focus', refreshClock)
    document.addEventListener('visibilitychange', refreshClock)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshClock)
      document.removeEventListener('visibilitychange', refreshClock)
    }
  }, [])
  const nowDate = useMemo(() => clock.toDate(), [clock])
  const todayKey = localDateKey(nowDate)

  const summaries = useMemo<PolicySummary[]>(
    () =>
      policies.map((policy) => ({
        id: policy.id,
        name: policy.name,
        lifecycle: getPolicyLifecycle(policy, nowDate),
        effectiveFrom: policy.effectiveFrom,
        effectiveUntil: policy.effectiveUntil,
        ownerId: policy.ownerId,
        createdBy: policy.createdBy,
        updatedAt: policy.updatedAt,
        submittedAt: policy.submittedAt,
      })),
    [policies, nowDate],
  )

  // The labels inside these rows follow the active language, so rebuild them when it changes.
  const policyParts = useMemo(
    () => buildPolicyBarParts(summaries, reviewOn),
    [summaries, reviewOn, i18nInstance.language], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const endingPolicies = useMemo(
    () => buildEndingPolicies(summaries, todayKey, 90),
    [summaries, todayKey],
  )
  const needRows = useMemo(
    () => (nowData ? buildNeedRows(nowData.needs, { workspaceId, role }) : []),
    [nowData, workspaceId, role, i18nInstance.language], // eslint-disable-line react-hooks/exhaustive-deps
  )

  async function save(input: PolicyDraftInput, signal?: AbortSignal) {
    try {
      const policy = await create(input)
      const outcome = policy.status === 'pending'
        ? t('overview.page.outcome.submitted')
        : policy.status === 'active'
          ? t('overview.page.outcome.published')
          : t('overview.page.outcome.draftSaved')
      if (signal?.aborted) {
        toast.success(t('overview.page.beforeCancel', { outcome }), {
          description: formatPolicyDisplayName(policy.name),
          action: { label: t('policyDetail.page.openPolicy'), onClick: () => navigate(`/policies/${policy.id}`) },
        })
        return policy
      }
      setEditorOpen(false)
      toast.success(outcome, { description: formatPolicyDisplayName(policy.name) })
      navigate(`/policies/${policy.id}`)
      return policy
    } catch (cause) {
      toast.error(t('overview.page.couldNotCreate'), { description: getMessage(cause, t('overview.page.pleaseTryAgain')) })
      throw cause
    }
  }

  function retryAll() {
    void refetchNow()
    void refetchDates()
    void refetchPolicies()
    void refetchSettings()
  }

  // Push history entries so Back returns to the previous date range.
  function handleRangeChange(next: typeof selection) {
    setSelection(next)
  }

  function showLast30Days() {
    setSelection({ range: '30d', from: '', to: '' })
  }

  const allFailed = !nowLoading && !datesLoading && !policiesLoading
    && Boolean(nowError) && Boolean(datesError) && Boolean(policiesError)
    && !nowData && !datesData && policies.length === 0

  const isFirstLoad = (nowLoading || datesLoading || policiesLoading) && !nowData && !datesData

  // Preserve the workspace setup flow when there are no policies and no history yet.
  if (policiesLoading && user && wasWorkspaceEmpty(user.id, selectedWorkspaceId)) {
    return (
      <>
        <GettingStartedLoading />
        <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} />
      </>
    )
  }
  if (!policiesLoading && !policiesError && !policies.length && !activity.length) {
    return (
      <>
        <GettingStarted
          workspaceName={workspaceName}
          isOwner={isOwner}
          canCreate={canCreate}
          onCreatePolicy={(next) => { setStarter(next); setEditorOpen(true) }}
          onNavigate={navigate}
        />
        <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} starter={starter} />
      </>
    )
  }

  const greeting = t('overview.page.greeting', { time: t(`overview.page.time.${timeOfDay(clock)}`), name: firstName(user?.name) || t('overview.page.there') })

  if (allFailed) {
    return (
      <>
        <div className="overview-page">
          <StateView
            kind="error"
            size="page"
            headingLevel={1}
            title={t('overview.page.loadErrorTitle')}
            description={t('overview.page.loadErrorBody')}
            action={{ label: t('overview.page.tryAgain'), onClick: retryAll }}
          />
        </div>
        <PolicyEditorDialog key="policy-editor" open={editorOpen} onOpenChange={setEditorOpen} onSave={save} policy={null} />
      </>
    )
  }

  const partialError = Boolean(nowError || datesError || policiesError || reviewStatus === 'unavailable')
  const subtitle = (() => {
    if (nowLoading && !nowData) return null
    if (isReviewer) return t('overview.page.subtitle.reviewer')
    const base = nowData
      ? needRows.length === 0
        ? t('overview.page.subtitle.nothing')
        : t(needRows.length === 1 ? 'overview.page.subtitle.one' : 'overview.page.subtitle.many', { n: needRows.length })
      : t('overview.page.subtitle.ready')
    return partialError ? `${base} ${t('overview.page.subtitle.partial')}` : base
  })()

  const repositories = nowData?.repositories ?? []
  const hasGithub = Boolean(nowData) && repositories.length > 0
  const hasAnyScannerSetUp = repositories.some(
    (repo) => repo.scanner.status !== 'not_set_up' || repo.scanner.last_run !== null,
  )
  const hasRetainedScans = Boolean(datesData && (datesData.scans.total > 0 || datesData.scans.untrusted_count > 0))
  const datesConfirmedEmpty = Boolean(datesData && !datesError && !hasRetainedScans)
  const showConnectGithub = Boolean(nowData) && !hasGithub && datesConfirmedEmpty
  const hasNoScansYet = hasGithub && !hasAnyScannerSetUp && datesConfirmedEmpty

  // Any active member can open Scan trends; only a non-member role has no access.
  const trendsHref = canRead(role)
    ? withWorkspaceId(`/scan-trends?${writeChartRange(selection).toString()}`, workspaceId)
    : undefined

  const visibleNeeds = showAllNeeds ? needRows : needRows.slice(0, MAX_NEEDS_VISIBLE)
  const hiddenNeedsCount = Math.max(0, needRows.length - MAX_NEEDS_VISIBLE)
  const needsHeading = isReviewer ? t('overview.page.goodToKnow') : t('overview.page.needsYou')
  const showReviewsWaiting = Boolean(nowData && nowData.reviews_waiting !== null)
    || (Boolean(nowError) && !nowData && !isReviewer)

  const header = (
    <header className="ov-hd">
      <div className="ov-hd-copy">
        <h1>{greeting}</h1>
        {subtitle ? (
          <p>{subtitle}</p>
        ) : (
          <Skeleton className="ov-skel-sub" aria-hidden="true" />
        )}
      </div>
      <div className="ov-hd-actions">
        <DateRangeControl
          value={selection}
          onChange={handleRangeChange}
          minDay={workspaceStartedDate}
          now={localNow}
        />
        {canCreate && (
          <Button
            size="page"
            className="primary-action ov-create"
            onClick={() => { setStarter(undefined); setEditorOpen(true) }}
          >
            <Plus aria-hidden="true" data-icon="inline-start" />
            <span>{t('overview.setup.createPolicy')}</span>
          </Button>
        )}
      </div>
    </header>
  )

  const scansSection = (
    <section
      className="ov-sec ov-scans"
      aria-labelledby="ov-scans-title"
      aria-busy={datesUpdating ? 'true' : 'false'}
    >
      <div className="ov-sh">
        <h2 id="ov-scans-title">
          {t('overview.page.scans')}
          {datesData && !datesError && !hasNoScansYet && !showConnectGithub && (
            <>{' '}<span className="ov-count-num">{formatCount(datesData.scans.total)}</span></>
          )}
        </h2>
        <div className="ov-sh-aside">
          {datesUpdating && (
            <span className="ov-updating" role="status">{t('overview.page.updating')}</span>
          )}
          <WhenBadge range={resolved.when} />
        </div>
      </div>

      <div className="ov-block-body">
        {datesLoading && !datesData ? (
          <div aria-hidden="true">
            <Skeleton className="ov-skel-sub" />
            <Skeleton className="ov-skel-chart" />
          </div>
        ) : datesError && !datesData ? (
          <StateNotice
            kind="error"
            message={t('overview.page.scansLoadError')}
            action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchDates() }}
          />
        ) : showConnectGithub ? (
          <StateView
            kind="empty"
            size="section"
            illustration={<ConnectIllustration />}
            title={t('overview.page.connectGithubTitle')}
            description={t('overview.page.connectGithubBody')}
            action={canConnectGitHub(role)
              ? { label: t('overview.setup.connectGithub'), icon: GithubIcon, href: withWorkspaceId('/repositories', workspaceId) }
              : undefined}
          />
        ) : hasNoScansYet ? (
          <StateView
            kind="empty"
            size="section"
            illustration={<WaitingIllustration />}
            title={t('overview.page.noScansTitle')}
            description={t('overview.page.noScansBody')}
            action={canSetUpScanner(role)
              ? {
                label: t('overview.page.addScanner'),
                href: repositories[0]
                  ? withWorkspaceId(`/repositories/${repositories[0].id}/scanner-setup`, workspaceId)
                  : withWorkspaceId('/repositories', workspaceId),
              }
              : undefined}
          />
        ) : datesData ? (
          <ScansContent
            data={datesData}
            workspaceId={workspaceId}
            workspaceName={workspaceName}
            now={localNow}
            onShowLast30Days={showLast30Days}
            trendsHref={trendsHref}
            error={datesError ? { message: t('overview.page.refreshScansFailed'), onRetry: () => void refetchDates() } : undefined}
          />
        ) : null}
      </div>
    </section>
  )

  const changesSection = (
    <section
      className="ov-sec ov-changes"
      aria-labelledby="ov-changes-title"
      aria-busy={datesUpdating ? 'true' : 'false'}
    >
      <div className="ov-sh">
        <h2 id="ov-changes-title">{isReviewer ? t('overview.page.changedPolicies') : t('overview.page.importantChanges')}</h2>
        <div className="ov-sh-aside">
          {datesUpdating && <span className="sr-only">{t('overview.page.updatingChanges')}</span>}
          <WhenBadge range={resolved.when} />
        </div>
      </div>

      <div className="ov-block-body">
        {datesLoading && !datesData ? (
          <div className="ov-skel-list" aria-hidden="true">
            {[0, 1, 2, 3].map((item) => <Skeleton key={item} className="ov-skel-row" />)}
          </div>
        ) : datesError && !datesData ? (
          <StateNotice
            kind="error"
            message={isReviewer ? t('overview.page.changedPoliciesLoadError') : t('overview.page.importantChangesLoadError')}
            action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchDates() }}
          />
        ) : datesData ? (
          isReviewer || datesData.important_changes === null ? (
            <PolicyChangesList
              items={datesData.policy_changes}
              workspaceId={workspaceId}
              now={localNow}
            />
          ) : (
            <ImportantChangesList
              block={datesData.important_changes}
              workspaceId={workspaceId}
              now={localNow}
            />
          )
        ) : null}
      </div>
    </section>
  )

  const reposSection = hasGithub || (nowLoading && !nowData) || (Boolean(nowError) && !nowData) ? (
    <section className="ov-sec ov-repos" aria-labelledby="ov-repos-title">
      <div className="ov-sh">
        <h2 id="ov-repos-title">
          {t('overview.page.repositories')}
          {nowData && repositories.length > 0 && (
            <>{' '}<span className="ov-count-num">{formatCount(repositories.length)}</span></>
          )}
        </h2>
        <WhenBadge now />
      </div>

      {nowLoading && !nowData ? (
        <div className="ov-skel-list" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((item) => <Skeleton key={item} className="ov-skel-row is-sm" />)}
        </div>
      ) : nowError && !nowData ? (
        <StateNotice
          kind="error"
          message={t('overview.page.repositoriesLoadError')}
          action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchNow() }}
        />
      ) : (
        <RepositoriesChart
          repositories={repositories}
          workspaceId={workspaceId}
          hideFindingsLead={hasNoScansYet}
        />
      )}
    </section>
  ) : null

  const waitingSection = showReviewsWaiting ? (
    <section className="ov-sec ov-waiting" aria-labelledby="ov-waiting-title">
      <div className="ov-sh">
        <h2 id="ov-waiting-title">
          {t('overview.page.reviewsWaiting')}
          {nowData?.reviews_waiting && (
            <>{' '}<span className="ov-count-num">{formatCount(nowData.reviews_waiting.total)}</span></>
          )}
        </h2>
        <WhenBadge now />
      </div>

      {nowLoading && !nowData ? (
        <div className="ov-skel-list" aria-hidden="true">
          {[0, 1, 2, 3].map((item) => <Skeleton key={item} className="ov-skel-row is-sm" />)}
        </div>
      ) : nowError && !nowData ? (
        <StateNotice
          kind="error"
          message={t('overview.page.reviewsLoadError')}
          action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchNow() }}
        />
      ) : nowData?.reviews_waiting ? (
        <ReviewsWaitingChart data={nowData.reviews_waiting} workspaceId={workspaceId} />
      ) : null}
    </section>
  ) : null

  const policiesSection = (
    <section className="ov-policies" aria-labelledby="ov-policies-title">
      <div className="ov-sh">
        <h2 id="ov-policies-title">
          {t('title')}
          {!policiesLoading && !policiesError && (
            <>{' '}<span className="ov-count-num">{formatCount(policies.length)}</span></>
          )}
        </h2>
        <WhenBadge now />
      </div>

      {policiesLoading || reviewStatus === 'loading' ? (
        <div className="ov-skel-list" aria-hidden="true">
          <Skeleton className="ov-skel-bar" />
          {[0, 1, 2].map((item) => <Skeleton key={item} className="ov-skel-row is-sm" />)}
        </div>
      ) : policiesError && !policies.length ? (
        <StateNotice
          kind="error"
          message={t('overview.page.policiesLoadError')}
          action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchPolicies() }}
        />
      ) : reviewStatus === 'unavailable' ? (
        <StateNotice
          kind="error"
          message={t('overview.page.approvalSettingsLoadError')}
          action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchSettings() }}
        />
      ) : (
        <PoliciesChart parts={policyParts} workspaceId={workspaceId} />
      )}
    </section>
  )

  const endingSection = (
    <section className="ov-ending" aria-labelledby="ov-ending-title">
      <div className="ov-sh">
        <h2 id="ov-ending-title">
          {t('overview.page.endingTitle')}
          {!policiesLoading && !policiesError && endingPolicies.length > 0 && (
            <>{' '}<span className="ov-count-num">{formatCount(endingPolicies.length)}</span></>
          )}
        </h2>
        <WhenBadge now />
      </div>

      {policiesLoading ? (
        <div className="ov-skel-list" aria-hidden="true">
          {[0, 1, 2, 3].map((item) => <Skeleton key={item} className="ov-skel-row is-sm" />)}
        </div>
      ) : policiesError && !policies.length ? (
        <StateNotice
          kind="error"
          message={t('overview.page.endingLoadError')}
          action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchPolicies() }}
        />
      ) : (
        <EndingSoonChart rows={endingPolicies} workspaceId={workspaceId} todayKey={todayKey} />
      )}
    </section>
  )

  const showSeparateNoGithubLayout = showConnectGithub && !hasNoScansYet

  return (
    <>
      <div className="overview-page">
        {isFirstLoad && (
          <p className="sr-only" role="status">{t('overview.page.loadingOverview')}</p>
        )}
        {header}

        {/* Placeholder: announcement banner goes here once built */}

        {/* Section 1: Needs you / Good to know */}
        <section className="ov-sec ov-needs" aria-labelledby="ov-needs-title">
          <div className="ov-sh">
            <h2 id="ov-needs-title">
              {needsHeading}
              {nowData && needRows.length > 0 && (
                <>{' '}<span className="ov-count-num">{formatCount(needRows.length)}</span></>
              )}
            </h2>
            <WhenBadge now />
          </div>

          {nowLoading && !nowData ? (
            <div className="ov-skel-list" aria-hidden="true">
              {[0, 1, 2, 3].map((item) => <Skeleton key={item} className="ov-skel-row" />)}
            </div>
          ) : nowError && !nowData ? (
            <StateNotice
              kind="error"
              message={t('overview.page.reviewsAndScansLoadError')}
              action={{ label: t('overview.page.tryAgain'), onClick: () => void refetchNow() }}
            />
          ) : needRows.length === 0 ? (
            <div className="ov-calm">
              <CaughtUpIllustration />
              <div>
                <h3>{t('overview.page.upToDateTitle')}</h3>
                <p>{t('overview.page.upToDateBody')}</p>
              </div>
            </div>
          ) : (
            <>
              <ul className="ov-nl">
                {visibleNeeds.map((row) => (
                  <NeedListItem key={row.key} row={row} />
                ))}
              </ul>
              {hiddenNeedsCount > 0 && (
                <button
                  type="button"
                  className="ov-more"
                  aria-expanded={showAllNeeds}
                  onClick={() => setShowAllNeeds((open) => !open)}
                >
                  {showAllNeeds ? t('overview.page.showFewer') : t('overview.page.showMore', { n: hiddenNeedsCount })}
                </button>
              )}
            </>
          )}
        </section>

        {showSeparateNoGithubLayout ? (
          <>
            {scansSection}
            <div className="ov-sec ov-half">
              {policiesSection}
              {endingSection}
            </div>
            {changesSection}
          </>
        ) : hasNoScansYet ? (
          <>
            {scansSection}
            <div className="ov-sec ov-two">
              {reposSection}
              {changesSection}
            </div>
            <div className="ov-sec ov-half">
              {policiesSection}
              {endingSection}
            </div>
          </>
        ) : (
          <>
            <div className="ov-two">
              {scansSection}
              {changesSection}
            </div>
            {(reposSection || waitingSection) && (
              <div className={reposSection && waitingSection ? 'ov-two is-wide' : undefined}>
                {reposSection}
                {waitingSection}
              </div>
            )}
            <div className="ov-sec ov-half">
              {policiesSection}
              {endingSection}
            </div>
          </>
        )}
      </div>

      <StarterPolicyPicker
        open={canCreate && pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={(next) => {
          setStarter(next)
          setPickerOpen(false)
          setEditorOpen(true)
        }}
      />
      <PolicyEditorDialog
        key="policy-editor"
        open={editorOpen}
        onOpenChange={setEditorOpen}
        onSave={save}
        policy={null}
        starter={starter}
      />
    </>
  )
}

function WhenBadge({ now, range }: { now?: boolean; range?: string }) {
  const { t } = useTranslation('policies')
  if (now) {
    return (
      <span className="ov-whn is-now" title={t('overview.page.whenNowTitle')}>
        <CircleDot aria-hidden="true" />
        {t('overview.page.now')}
      </span>
    )
  }
  return (
    <span className="ov-whn">
      <CalendarDays aria-hidden="true" />
      {range}
    </span>
  )
}

function NeedListItem({ row }: { row: NeedRow }) {
  const { t } = useTranslation('policies')
  const Icon = NEED_ICONS[row.key]
  const severityLabel = row.severity
    ? t(SEVERITY_KEY[row.severity])
    : null
  const linkLabel = `${row.actionLabel} ${row.title}`

  return (
    <li data-need={row.key}>
      <span className={`ov-nl-icon is-${row.tone}`} aria-hidden="true">
        <Icon />
      </span>
      <h3>{row.title}</h3>
      <p>
        {row.hasTypeSafeKeyMissing ? (
          <>
            {row.typeSafeDetailPrefix} ·{' '}
            <span className="ov-ts">
              <TypeSafeLogo className="size-3.5 align-baseline" />
              {t('overview.page.typeSafeKeyMissing')}
            </span>
            {row.typeSafeDetailSuffix ? ` · ${row.typeSafeDetailSuffix}` : null}
            {row.detailParts.length > 0 ? ` · ${row.detailParts.join(' · ')}` : null}
          </>
        ) : (
          <>
            {row.detailParts.join(' · ')}
            {severityLabel && row.severity && (
              <>
                {row.detailParts.length > 0 ? ' · ' : null}
                <span className={`ov-sv1 is-${row.severity}`}>
                  <ShieldAlert aria-hidden="true" />
                  {severityLabel}
                </span>
              </>
            )}
          </>
        )}
      </p>
      <Link
        className="ov-nl-action"
        to={row.href}
        aria-label={linkLabel}
      >
        {row.actionLabel}
      </Link>
      <Link
        className="ov-nl-go"
        to={row.href}
        aria-label={linkLabel}
      >
        <ChevronRight className="size-4" aria-hidden="true" />
      </Link>
    </li>
  )
}

function ScansContent({
  data,
  workspaceId,
  workspaceName,
  now,
  onShowLast30Days,
  trendsHref,
  error,
}: {
  data: NonNullable<ReturnType<typeof useOverviewDates>['data']>
  workspaceId: string
  workspaceName: string
  now: Date
  onShowLast30Days: () => void
  trendsHref?: string
  error?: { message: string; onRetry: () => void }
}) {
  const { t, i18n } = useTranslation('policies')
  const { range, scans } = data
  const [showTable, setShowTable] = useState(false)
  const startedDate = dayStart(range.workspace_started_date)
  const startedLabel = startedDate ? shortDay(startedDate, now) : range.workspace_started_date

  const refreshErrorNotice = error ? (
    <StateNotice
      kind="error"
      message={error.message}
      action={{ label: t('overview.page.tryAgain'), onClick: error.onRetry }}
    />
  ) : null

  if (range.before_workspace_start) {
    return (
      <>
        {refreshErrorNotice}
        <p className="ov-none">
          <StatusLabel kind="off">{t('overview.page.beforeStart', { name: workspaceName, date: startedLabel })}</StatusLabel>
        </p>
        <p className="ov-lks">
          <button type="button" className="ov-link" onClick={onShowLast30Days}>{t('overview.page.showLast30Days')}</button>
        </p>
      </>
    )
  }

  if (scans.total === 0) {
    return (
      <>
        {refreshErrorNotice}
        <p className="ov-none">
          <StatusLabel kind="off">
            {scans.untrusted_count > 0 ? t('overview.page.noConfirmedScans') : t('overview.page.noScansOnDates')}
          </StatusLabel>
        </p>
        <p className="ov-lks">
          <button type="button" className="ov-link" onClick={onShowLast30Days}>{t('overview.page.showLast30Days')}</button>
          {scans.untrusted_count > 0 && (
            <span className="ov-meta-note">
              {t(scans.untrusted_count === 1 ? 'overview.page.unconfirmedOne' : 'overview.page.unconfirmedMany', { n: formatCount(scans.untrusted_count) })}
            </span>
          )}
        </p>
      </>
    )
  }

  const series = scanSeries(scans.previous?.counts)
  const isFew = scans.total < 10

  const footerNotes = (
    <p className="ov-lks">
      {trendsHref && (
        <Link className="ov-link" to={trendsHref}>{t('overview.page.scanTrends')}</Link>
      )}
      {!isFew && (
        <ChartTableToggle open={showTable} onToggle={() => setShowTable((open) => !open)} />
      )}
      {isFew && (
        <span className="ov-meta-note">
          <ChartColumn aria-hidden="true" />
          {t('overview.page.chartStartsAt10')}
        </span>
      )}
      {!isFew && scans.previous && (
        <span className="ov-meta-note">
          <ArrowUp aria-hidden="true" />
          <ArrowDown aria-hidden="true" />
          {t('overview.page.against', { range: formatRangeWords(scans.previous.from, scans.previous.to, now) })}
        </span>
      )}
      {!isFew && !scans.previous && range.days > 1 && !range.cut_at_workspace_start && (
        <span className="ov-meta-note">
          <History aria-hidden="true" />
          {t('overview.page.nothingEarlier')}
        </span>
      )}
      {range.cut_at_workspace_start && (
        <span className="ov-meta-note">
          <History aria-hidden="true" />
          {t('overview.page.workspaceStarted', { date: startedLabel })}
        </span>
      )}
      {scans.untrusted_count > 0 && (
        <span className="ov-meta-note">
          {t(scans.untrusted_count === 1 ? 'overview.page.unconfirmedOne' : 'overview.page.unconfirmedMany', { n: formatCount(scans.untrusted_count) })}
        </span>
      )}
    </p>
  )

  if (isFew) {
    const legendItems = series.map((item) => ({
      ...item,
      value: scans.counts[item.key as keyof typeof scans.counts] ?? 0,
    }))
    return (
      <>
        {refreshErrorNotice}
        <ChartLegend label={t('overview.page.scansTotals')} items={legendItems} />
        <ul className="ov-fs">
          {scans.recent.map((item) => (
            <li key={item.id}>
              <ScannerVerdict verdict={item.verdict} />
              <Link to={withWorkspaceId(`/repositories/${item.repository_id}/scans/${item.id}`, workspaceId)}>
                {item.pr_title ?? `${item.repository_name} ${item.pr_number ? `#${item.pr_number}` : ''}`}
              </Link>
              <span className="ov-fs-meta">
                {item.repository_name}{item.pr_number ? ` #${item.pr_number}` : ''}
              </span>
              <span className="ov-fs-time">{formatShortWhen(item.completed_at, now, i18n.language)}</span>
            </li>
          ))}
        </ul>
        {footerNotes}
      </>
    )
  }

  return (
    <ColumnChart
      label={t('overview.page.scans')}
      noun={[t('overview.page.scanNoun.one'), t('overview.page.scanNoun.many')]}
      unit={range.unit}
      series={series}
      columns={scanColumns(range.unit, scans.buckets, now)}
      error={error}
      table={showTable}
      onTableChange={setShowTable}
      hideToggle
      footer={footerNotes}
    />
  )
}

function ImportantChangesList({
  block,
  workspaceId,
  now,
}: {
  block: ImportantChangesBlock
  workspaceId: string
  now: Date
}) {
  const { t, i18n } = useTranslation('policies')
  const keptDate = block.kept_since_date ? dayStart(block.kept_since_date) : null
  const keptLabel = keptDate ? shortDay(keptDate, now) : block.kept_since_date
  const auditHref = withWorkspaceId('/audit-log', workspaceId)

  if (block.items.length === 0) {
    return (
      <>
        <p className="ov-none">
          <StatusLabel kind="off">
            {block.not_kept_in_range && keptLabel
              ? t('overview.page.notKeptBefore', { date: keptLabel })
              : t('overview.page.noChangesDates')}
          </StatusLabel>
        </p>
        <p className="ov-lks">
          <Link className="ov-link" to={auditHref}>{t('overview.page.auditLog')}</Link>
          {block.partially_kept && keptLabel && (
            <span className="ov-meta-note">
              <History aria-hidden="true" />
              {t('overview.page.keptSince', { date: keptLabel })}
            </span>
          )}
        </p>
      </>
    )
  }

  return (
    <>
      <ul className="ov-ch">
        {block.items.slice(0, 4).map((item) => {
          const Icon = changeIcon(item.action)
          const parts = describeImportantChange(item, i18n.language)
          return (
            <li key={item.id}>
              <Icon aria-hidden="true" />
              <span>
                {renderSentenceParts(parts)}
                <small>{item.actor_name}, {formatShortWhen(item.occurred_at, now, i18n.language)}</small>
              </span>
            </li>
          )
        })}
      </ul>
      <p className="ov-lks">
        <Link className="ov-link" to={auditHref}>{t('overview.page.auditLog')}</Link>
        {block.partially_kept && keptLabel && (
          <span className="ov-meta-note">
            <History aria-hidden="true" />
            {t('overview.page.keptSince', { date: keptLabel })}
          </span>
        )}
      </p>
    </>
  )
}

function PolicyChangesList({
  items,
  workspaceId,
  now,
}: {
  items: PolicyChangeItem[]
  workspaceId: string
  now: Date
}) {
  const { t, i18n } = useTranslation('policies')
  const policiesHref = withWorkspaceId('/policies', workspaceId)
  if (items.length === 0) {
    return (
      <>
        <p className="ov-none">
          <StatusLabel kind="off">{t('overview.page.noPolicyChangesDates')}</StatusLabel>
        </p>
        <p className="ov-lks">
          <Link className="ov-link" to={policiesHref}>{t('overview.page.allPolicies')}</Link>
        </p>
      </>
    )
  }

  return (
    <>
      <ul className="ov-ch">
        {items.slice(0, 4).map((item) => {
          const Icon = policyChangeIcon(item.action)
          const verb = policyChangeVerb(item.action, i18n.language)
          return (
            <li key={item.id}>
              <Icon aria-hidden="true" />
              <span>
                <strong>{item.policy_name}</strong> {verb}
                <small>{item.actor_name}, {formatShortWhen(item.occurred_at, now, i18n.language)}</small>
              </span>
            </li>
          )
        })}
      </ul>
      <p className="ov-lks">
        <Link className="ov-link" to={policiesHref}>{t('overview.page.allPolicies')}</Link>
      </p>
    </>
  )
}

function RepositoriesChart({
  repositories,
  workspaceId,
  hideFindingsLead,
}: {
  repositories: OverviewRepository[]
  workspaceId: string
  hideFindingsLead: boolean
}) {
  const { t } = useTranslation('policies')
  const visible = repositories.slice(0, MAX_REPOS_VISIBLE)
  const hasAnyFindings = visible.some((repo) => repo.open_pr_findings !== null)
  const series = SEVERITY_TONES.map((item) => ({ ...item, label: t(SEVERITY_KEY[item.key]) }))

  if (hideFindingsLead || !hasAnyFindings) {
    return (
      <>
        <ul className="ov-repos-plain" aria-label={t('overview.page.repositories')}>
          {visible.map((repo) => {
            const status = repo.scanner.status
            return (
              <li key={repo.id}>
                <Link to={withWorkspaceId(`/repositories/${repo.id}`, workspaceId)}>{repo.name}</Link>
                <StatusLabel kind={REPO_STATUS_KIND[status]}>{t(REPO_STATUS_KEY[status])}</StatusLabel>
              </li>
            )
          })}
        </ul>
        {repositories.length > MAX_REPOS_VISIBLE && (
          <p className="ov-lks">
            <Link className="ov-link" to={withWorkspaceId('/repositories', workspaceId)}>
              {t('overview.page.allRepos', { n: formatCount(repositories.length) })}
            </Link>
          </p>
        )}
      </>
    )
  }

  const rows: SplitRow[] = visible.map((repo) => {
    const status = repo.scanner.status
    const values = repo.open_pr_findings
      ? {
        critical: repo.open_pr_findings.critical,
        high: repo.open_pr_findings.high,
        medium: repo.open_pr_findings.medium,
        low: repo.open_pr_findings.low,
      }
      : null
    return {
      key: repo.id,
      name: repo.name,
      href: withWorkspaceId(`/repositories/${repo.id}`, workspaceId),
      status: <StatusLabel kind={REPO_STATUS_KIND[status]}>{t(REPO_STATUS_KEY[status])}</StatusLabel>,
      values,
      emptyText: t('overview.page.notScanned'),
    }
  })

  return (
    <SplitRows
      label={t('overview.page.repositories')}
      nameHeading={t('overview.page.repository')}
      series={series}
      rows={rows}
      lead={t('overview.page.findingsLead')}
      hideToggle
      footer={
        repositories.length > MAX_REPOS_VISIBLE ? (
          <p className="ov-lks">
            <Link className="ov-link" to={withWorkspaceId('/repositories', workspaceId)}>
              {t('overview.page.allRepos', { n: formatCount(repositories.length) })}
            </Link>
          </p>
        ) : undefined
      }
    />
  )
}

function ReviewsWaitingChart({ data, workspaceId }: { data: ReviewsWaiting; workspaceId: string }) {
  const { t, i18n } = useTranslation('policies')
  const reviewsHref = withWorkspaceId('/security-reviews', workspaceId)

  if (data.total === 0) {
    return (
      <p className="ov-none">
        <StatusLabel kind="on">{t('overview.page.noneWaiting')}</StatusLabel>
      </p>
    )
  }

  if (data.total < 3) {
    const ageText = data.oldest_days !== null && data.oldest_days !== undefined
      ? t('overview.page.waitingAge', { age: formatAgeDays(data.oldest_days, i18n.language) })
      : t('overview.page.waiting')
    return (
      <>
        <p className="ov-none">
          <StatusLabel kind="wait">{ageText}</StatusLabel>
        </p>
        <p className="ov-lks">
          <Link className="ov-link" to={reviewsHref}>
            {data.total === 1 ? t('overview.page.openReviewOne') : t('overview.page.openReviewMany')}
          </Link>
        </p>
      </>
    )
  }

  const rows: BarRow[] = [
    { key: 'under_1_day', name: t('overview.page.ageBuckets.under1'), value: data.buckets.under_1_day, tone: 'review' },
    { key: 'days_1_to_2', name: t('overview.page.ageBuckets.days1to2'), value: data.buckets.days_1_to_2, tone: 'review' },
    { key: 'days_3_to_6', name: t('overview.page.ageBuckets.days3to6'), value: data.buckets.days_3_to_6, tone: 'review' },
    { key: 'days_7_or_more', name: t('overview.page.ageBuckets.days7plus'), value: data.buckets.days_7_or_more, tone: 'review' },
  ]

  return (
    <BarRows
      label={t('overview.page.reviewsWaiting')}
      headings={[t('overview.page.headingAge'), t('overview.page.headingReviews')]}
      rows={rows}
      hideToggle
      footer={
        <p className="ov-lks">
          <Link className="ov-link" to={reviewsHref}>{t('overview.page.openReviewMany')}</Link>
          {data.oldest_days !== null && data.oldest_days !== undefined && (
            <span className="ov-meta-note">{t('overview.model.oldest', { age: formatAgeDays(data.oldest_days, i18n.language) })}</span>
          )}
        </p>
      }
    />
  )
}

function PoliciesChart({ parts, workspaceId }: { parts: ReturnType<typeof buildPolicyBarParts>; workspaceId: string }) {
  const { t } = useTranslation('policies')
  const total = parts.reduce((sum, item) => sum + item.value, 0)
  return (
    <div className="ov-policies-body">
      <SplitBar
        label={t('title')}
        nameHeading={t('overview.page.statusHeading')}
        valueHeading={t('title')}
        parts={parts}
        hideToggle
        empty={t('overview.page.noPoliciesYet')}
        footer={total > 0 ? (
          <p className="ov-lks">
            <Link className="ov-link" to={withWorkspaceId('/policies', workspaceId)}>{t('overview.page.allPolicies')}</Link>
          </p>
        ) : undefined}
      />
    </div>
  )
}

function EndingSoonChart({
  rows,
  workspaceId,
  todayKey,
}: {
  rows: ReturnType<typeof buildEndingPolicies>
  workspaceId: string
  todayKey: string
}) {
  const { t } = useTranslation('policies')
  if (rows.length === 0) {
    return (
      <>
        <p className="ov-none">
          <StatusLabel kind="on">{t('overview.page.none')}</StatusLabel>
        </p>
        <p className="ov-lks">
          <Link className="ov-link" to={withWorkspaceId('/policies?view=calendar', workspaceId)}>{t('overview.page.calendar')}</Link>
        </p>
      </>
    )
  }

  const barRows: BarRow[] = rows.slice(0, 6).map((item) => {
    const label = item.daysLeft === 0
      ? t('overview.page.today')
      : item.daysLeft === 1
        ? t('overview.model.age.one')
        : t('overview.model.age.many', { n: item.daysLeft })
    return {
      key: item.id,
      name: formatPolicyDisplayName(item.name),
      value: Math.max(1, item.daysLeft),
      tone: item.soon ? 'review' : 'later',
      href: withWorkspaceId(`/policies/${item.id}`, workspaceId),
      valueText: label,
      end: item.soon ? (
        <span className="ov-ending-soon">
          <TriangleAlert aria-hidden="true" />
          {label}
        </span>
      ) : (
        <span className="text-[var(--text-muted)]">{label}</span>
      ),
    }
  })

  const monthTicks = buildEndingMonthTicks(todayKey, 90)

  return (
    <BarRows
      label={t('overview.page.endingTitle')}
      headings={[t('overview.page.headingPolicy'), t('overview.page.endsIn')]}
      rows={barRows}
      max={90}
      hideToggle
      footer={
        <>
          <div className="ov-ending-axis" aria-hidden="true">
            <span />
            <span className="ov-ending-axis-ticks">
              <span style={{ left: '0%' }}>{t('overview.page.today')}</span>
              {monthTicks.map((tick) => (
                <span key={tick.label} style={{ left: `${tick.percent.toFixed(2)}%` }}>{tick.label}</span>
              ))}
            </span>
          </div>
          <p className="ov-lks">
            <Link className="ov-link" to={withWorkspaceId('/policies?view=calendar', workspaceId)}>{t('overview.page.calendar')}</Link>
          </p>
        </>
      }
    />
  )
}

function renderSentenceParts(parts: ImportantSentencePart[]): ReactNode {
  return parts.map((part, index) => (
    part.strong
      ? <strong key={index}>{part.text}</strong>
      : <span key={index}>{part.text}</span>
  ))
}

function changeIcon(action: string) {
  if (action.startsWith('scanner.trust')) return ShieldOff
  if (action.startsWith('github.')) return Link2
  if (action.startsWith('api_key.')) return KeyRound
  if (action.startsWith('member.')) return Users
  return ShieldAlert
}

function policyChangeIcon(action: string) {
  switch (action) {
    case 'submitted': return Send
    case 'approved': return ClipboardCheck
    case 'rejected': return RotateCcw
    case 'reopened':
    case 'returned_to_draft': return Pencil
    case 'deactivated': return PowerOff
    case 'reactivated': return Power
    case 'labels_changed': return Tag
    case 'published':
    default: return Plus
  }
}

function formatShortWhen(iso: string, now: Date, language?: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return ''
  const lng = language ?? i18n.language
  const dayKey = localDateKey(parsed)
  const todayKey = localDateKey(now)
  const time = `${String(parsed.getHours()).padStart(2, '0')}:${String(parsed.getMinutes()).padStart(2, '0')}`
  if (dayKey === todayKey) return i18n.t('policies:overview.page.todayAt', { time, lng })
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (dayKey === localDateKey(yesterday)) return i18n.t('policies:overview.page.yesterdayAt', { time, lng })
  return shortDay(parsed, now)
}

function firstName(name?: string) {
  return name?.trim().split(/\s+/)[0] || ''
}

function timeOfDay(date: Dayjs) {
  const hour = date.hour()
  return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : 'evening'
}

function getMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}
