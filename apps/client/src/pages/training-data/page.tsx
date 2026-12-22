import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowRight, ChevronRight, X } from 'lucide-react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { formatShortDate } from '@/libs/platform/format'
import { trainingApi, trainingKey, type TrainingSample, type TrainingSummary } from '@/libs/training-data/api'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useAuth } from '@/stores/auth-store'
import { TrainingDownloads } from './downloads'
import { TrainingFiltersSheet } from './filters'
import { useFilterNames } from './use-filter-names'
import { count, disagreementLabels, filterLabels, filterParams, humanize, incompleteLabel, readFilters, verdictLabel } from './format'
import './training-data.css'

export function TrainingDataPage({ hasRoute }: { hasRoute: (path: string) => boolean }) {
  const { workspaceId = '' } = useParams()
  const { user } = useAuth()
  const reviewsPath = withWorkspaceId('/security-reviews', workspaceId)
  return <TrainingLibrary key={`${workspaceId}:${user?.id ?? ''}`} workspaceId={workspaceId} userId={user?.id ?? ''}
    reviewsPath={hasRoute(reviewsPath) ? reviewsPath : undefined} />
}

function TrainingLibrary({ workspaceId, userId, reviewsPath }: { workspaceId: string; userId: string; reviewsPath?: string }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const filters = readFilters(params)
  const filtersKey = filterParams(filters).toString()
  const key = trainingKey(workspaceId, userId)
  const samples = useInfiniteQuery({
    queryKey: [...key, 'samples', filters],
    queryFn: ({ pageParam, signal }) => trainingApi.list(workspaceId, filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  })
  const overall = useQuery({ queryKey: [...key, 'summary', {}], queryFn: ({ signal }) => trainingApi.summary(workspaceId, {}, signal) })
  const filtered = useQuery({
    queryKey: [...key, 'summary', filters],
    queryFn: ({ signal }) => trainingApi.summary(workspaceId, filters, signal),
    enabled: filtersKey !== '',
  })
  const matching = filtersKey ? filtered : overall
  const items = [...new Map(samples.data?.pages.flatMap(({ items }) => items.map((item) => [item.id, item] as const))).values()]
  const { names, optionsFailed } = useFilterNames(workspaceId, items)
  const labels = filterLabels(filters, names)
  const retry = () => {
    void (samples.isFetchNextPageError ? samples.fetchNextPage() : samples.refetch())
    if (overall.isError) void overall.refetch()
    if (filtersKey && filtered.isError) void filtered.refetch()
  }

  return <div className="training-page">
    <div className="training-header">
      <h1>Training data</h1>
      <div className="training-toolbar">
        <TrainingFiltersSheet filters={filters} names={names} optionsFailed={optionsFailed} onApply={(next) => setParams(filterParams(next))} />
        <TrainingDownloads workspaceId={workspaceId} userId={userId} filters={filters} summary={matching.data} names={names} />
      </div>
      {overall.data && <Summary summary={overall.data} />}
      {overall.isPending && <Skeleton className="h-16 w-full training-summary" aria-label="Loading training summary" role="status" />}
    </div>
    <div className="training-applied">
      {samples.data && matching.data && <span role="status">Showing {items.length.toLocaleString()} of {matching.data.total.toLocaleString()}</span>}
      {labels.map(([key, label]) => <button className="training-chip" type="button" key={key} aria-label={`Remove ${label}`} onClick={() => setParams(filterParams({ ...filters, [key]: undefined }))}>{label}<X aria-hidden="true" /></button>)}
      {labels.length > 0 && <Button variant="ghost" size="sm" onClick={() => setParams({})}>Clear all</Button>}
      <Link className="training-retention-link" to={withWorkspaceId('/workspace-management?section=training-data', workspaceId)}>Retention settings</Link>
    </div>
    {samples.isPending && <div className="training-skeleton" aria-label="Loading training samples" role="status">
      {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-20 w-full" />)}
    </div>}
    {samples.isError && !samples.data && <StateView kind="error" title="Could not load training samples" action={{ label: 'Try again', onClick: retry }} />}
    {samples.data && (samples.isError || overall.isError || matching.isError) && <StateNotice kind="error" message="Some training data could not be refreshed." action={{ label: 'Try again', onClick: retry }} />}
    {samples.data && items.length === 0 && <StateView
      kind={labels.length ? 'no-results' : 'empty'}
      title={labels.length ? 'No samples match these filters' : 'No training samples yet'}
      description={labels.length ? 'Change the filters to see more samples.' : 'A sample is saved each time someone finishes a security review.'}
      action={labels.length ? { label: 'Clear filters', onClick: () => setParams({}) } : {
        label: reviewsPath ? 'Open security reviews' : 'Open repository',
        onClick: () => navigate(reviewsPath ?? withWorkspaceId('/repositories', workspaceId)),
      }}
    />}
    {items.length > 0 && <ul className="training-samples" aria-label="Training samples">
      {items.map((item) => <SampleRow key={item.id} sample={item} riskNames={names.risk} search={filtersKey} />)}
    </ul>}
    {samples.hasNextPage && !samples.isFetchNextPageError && <div className="training-more">
      <Button variant="outline" disabled={samples.isFetchingNextPage} onClick={() => void samples.fetchNextPage()}>{samples.isFetchingNextPage ? 'Loading…' : 'Show more'}</Button>
    </div>}
  </div>
}

function Summary({ summary }: { summary: TrainingSummary }) {
  return <section className="training-summary" aria-label="Training data summary">
    <div className="training-summary-counts">
      <strong>{count(summary.total, 'sample')}</strong>
      <span>{summary.safe.toLocaleString()} safe · {summary.risky.toLocaleString()} risky</span>
      <span>{count(summary.disagreements, 'disagreement')}</span>
      <span>{summary.excluded.toLocaleString()} excluded · {summary.incomplete.toLocaleString()} incomplete</span>
    </div>
    {summary.top_risk_types.length > 0 && <p><strong>Most common risk types</strong> {summary.top_risk_types.map((risk) => `${risk.name ?? humanize(risk.key)} ${risk.samples.toLocaleString()}`).join(' · ')}</p>}
  </section>
}

function SampleRow({ sample, riskNames, search }: { sample: TrainingSample; riskNames: Map<string, string>; search: string }) {
  return <li>
    <article className="training-entry">
      <h2>
        <Link to={{ pathname: sample.id, search }} className="training-entry-link">{sample.primary_path ?? 'Sample without a file path'}</Link>
        {sample.file_count > 1 && <span className="training-quiet">+ {count(sample.file_count - 1, 'file')}</span>}
        <ChevronRight className="training-entry-chevron" aria-hidden="true" />
      </h2>
      <div className="training-entry-answer">
        <span><span className="training-quiet">Scanner</span> {verdictLabel(sample.scanner_verdict)}</span><ArrowRight aria-hidden="true" />
        <span><span className="training-quiet">Human</span> <strong>{humanize(sample.decision)}</strong></span>
        <span className="training-label" data-severity={sample.severity}>{humanize(sample.severity)}</span>
        {sample.risk_type_keys.map((risk) => <span key={risk} className="training-label">{riskNames.get(risk) ?? humanize(risk)}</span>)}
      </div>
      <div className="training-meta">
        <span>{sample.repository_full_name}{sample.pr_number == null ? '' : ` #${sample.pr_number}`}</span>
        <span>{sample.reviewer_name ?? 'Unknown reviewer'}</span>
        <time dateTime={sample.decided_at}>{formatShortDate(sample.decided_at)}</time>
        {sample.revision > 1 && <span>Edited</span>}
      </div>
      {(sample.disagreement.length > 0 || !sample.complete || sample.excluded) && <div className="training-tags">
        {sample.disagreement.map((type) => <span className="training-label" key={type}>Disagreement · {disagreementLabels[type]}</span>)}
        {!sample.complete && <span className="training-label">{['Incomplete', incompleteLabel(sample.incomplete_reason)].filter(Boolean).join(' · ')}</span>}
        {sample.excluded && <span className="training-label">Excluded from training</span>}
      </div>}
    </article>
  </li>
}
