import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowRight, ChevronRight, X } from 'lucide-react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { formatCount } from '@/libs/format'
import { formatShortDate } from '@/libs/platform/format'
import { trainingApi, trainingKey, type TrainingSample, type TrainingSummary } from '@/libs/training-data/api'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useAuth } from '@/stores/auth-store'
import { TrainingDownloads } from './downloads'
import { TrainingFiltersSheet } from './filters'
import { useFilterNames } from './use-filter-names'
import { count, decisionLabel, disagreementLabels, filterLabels, filterParams, humanize, incompleteLabel, readFilters, severityLabel, verdictLabel } from './format'
import './training-data.css'

export function TrainingDataPage() {
  const { workspaceId = '' } = useParams()
  const { user } = useAuth()
  return <TrainingLibrary key={`${workspaceId}:${user?.id ?? ''}`} workspaceId={workspaceId} userId={user?.id ?? ''} />
}

function TrainingLibrary({ workspaceId, userId }: { workspaceId: string; userId: string }) {
  const { t } = useTranslation('settings')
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

  return <MainPage className="training-page">
    <MainPageHeader
      title={t('trainingData.page.title')}
      actions={<div className="training-toolbar">
        <TrainingFiltersSheet filters={filters} names={names} optionsFailed={optionsFailed} onApply={(next) => setParams(filterParams(next))} />
        <TrainingDownloads workspaceId={workspaceId} userId={userId} filters={filters} summary={matching.data} names={names} />
      </div>}
    />
    {overall.data && <Summary summary={overall.data} />}
    {overall.isPending && <Skeleton className="h-16 w-full training-summary" aria-label={t('trainingData.page.loadingSummary')} role="status" />}
    <div className="training-applied">
      {samples.data && matching.data && <span role="status">{t('trainingData.page.showing', { shown: formatCount(items.length), total: formatCount(matching.data.total) })}</span>}
      {labels.map(([key, label]) => <button className="training-chip" type="button" key={key} aria-label={t('trainingData.page.removeFilter', { label })} onClick={() => setParams(filterParams({ ...filters, [key]: undefined }))}>{label}<X aria-hidden="true" /></button>)}
      {labels.length > 0 && <Button variant="ghost" size="sm" onClick={() => setParams({})}>{t('trainingData.page.clearAll')}</Button>}
      <Link className="training-retention-link" to={withWorkspaceId('/workspace-management?section=training-data', workspaceId)}>{t('trainingData.page.retention')}</Link>
    </div>
    {samples.isPending && <div className="training-skeleton" aria-label={t('trainingData.page.loadingSamples')} role="status">
      {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-20 w-full" />)}
    </div>}
    {samples.isError && !samples.data && <StateView kind="error" title={t('trainingData.page.samplesError')} action={{ label: t('trainingData.page.tryAgain'), onClick: retry }} />}
    {samples.data && (samples.isError || overall.isError || matching.isError) && <StateNotice kind="error" message={t('trainingData.page.refreshError')} action={{ label: t('trainingData.page.tryAgain'), onClick: retry }} />}
    {samples.data && items.length === 0 && <StateView
      kind={labels.length ? 'no-results' : 'empty'}
      title={labels.length ? t('trainingData.page.noMatchTitle') : t('trainingData.page.emptyTitle')}
      description={labels.length ? t('trainingData.page.noMatchDescription') : t('trainingData.page.emptyDescription')}
      action={labels.length ? { label: t('trainingData.page.clearFilters'), onClick: () => setParams({}) } : { label: t('trainingData.page.openReviews'), onClick: () => navigate(withWorkspaceId('/security-reviews', workspaceId)) }}
    />}
    {items.length > 0 && <ul className="training-samples" aria-label={t('trainingData.page.listLabel')}>
      {items.map((item) => <SampleRow key={item.id} sample={item} riskNames={names.risk} search={filtersKey} />)}
    </ul>}
    {samples.hasNextPage && !samples.isFetchNextPageError && <div className="training-more">
      <Button variant="outline" disabled={samples.isFetchingNextPage} onClick={() => void samples.fetchNextPage()}>{samples.isFetchingNextPage ? t('trainingData.page.loadingMore') : t('trainingData.page.showMore')}</Button>
    </div>}
  </MainPage>
}

function Summary({ summary }: { summary: TrainingSummary }) {
  const { t } = useTranslation('settings')
  return <section className="training-summary" aria-label={t('trainingData.page.summaryAria')}>
    <div className="training-summary-counts">
      <strong>{count(summary.total, 'sample')}</strong>
      <span>{t('trainingData.page.safeRisky', { safe: formatCount(summary.safe), risky: formatCount(summary.risky) })}</span>
      <span>{count(summary.disagreements, 'disagreement')}</span>
      <span>{t('trainingData.page.excludedIncomplete', { excluded: formatCount(summary.excluded), incomplete: formatCount(summary.incomplete) })}</span>
    </div>
    {summary.top_risk_types.length > 0 && <p><strong>{t('trainingData.page.topRisk')}</strong> {summary.top_risk_types.map((risk) => `${risk.name ?? humanize(risk.key)} ${formatCount(risk.samples)}`).join(' · ')}</p>}
  </section>
}

function SampleRow({ sample, riskNames, search }: { sample: TrainingSample; riskNames: Map<string, string>; search: string }) {
  const { t } = useTranslation('settings')
  return <li>
    <article className="training-entry">
      <h2>
        <Link to={{ pathname: sample.id, search }} className="training-entry-link">{sample.primary_path ?? t('trainingData.page.sampleNoPath')}</Link>
        {sample.file_count > 1 && <span className="training-quiet">+ {count(sample.file_count - 1, 'file')}</span>}
        <ChevronRight className="training-entry-chevron" aria-hidden="true" />
      </h2>
      <div className="training-entry-answer">
        <span><span className="training-quiet">{t('trainingData.page.scanner')}</span> {verdictLabel(sample.scanner_verdict)}</span><ArrowRight aria-hidden="true" />
        <span><span className="training-quiet">{t('trainingData.page.human')}</span> <strong>{decisionLabel(sample.decision)}</strong></span>
        <span className="training-label" data-severity={sample.severity}>{severityLabel(sample.severity)}</span>
        {sample.risk_type_keys.map((risk) => <span key={risk} className="training-label">{riskNames.get(risk) ?? humanize(risk)}</span>)}
      </div>
      <div className="training-meta">
        <span>{sample.repository_full_name}{sample.pr_number == null ? '' : ` #${sample.pr_number}`}</span>
        <span>{sample.reviewer_name ?? t('trainingData.page.unknownReviewer')}</span>
        <time dateTime={sample.decided_at}>{formatShortDate(sample.decided_at)}</time>
        {sample.revision > 1 && <span>{t('trainingData.page.edited')}</span>}
      </div>
      {(sample.disagreement.length > 0 || !sample.complete || sample.excluded) && <div className="training-tags">
        {sample.disagreement.map((type) => <span className="training-label" key={type}>{t('trainingData.page.disagreementPrefix', { label: disagreementLabels[type] })}</span>)}
        {!sample.complete && <span className="training-label">{[t('trainingData.incomplete'), incompleteLabel(sample.incomplete_reason)].filter(Boolean).join(' · ')}</span>}
        {sample.excluded && <span className="training-label">{t('trainingData.page.excluded')}</span>}
      </div>}
    </article>
  </li>
}
