import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, CircleDot, GitBranch, History, Hourglass, X } from 'lucide-react'
import { BarRows } from '@/components/charts/bar-rows'
import { ChartLegend } from '@/components/charts/chart-legend'
import { ChartTableToggle } from '@/components/charts/chart-table'
import { ColumnChart, type ChartSeries } from '@/components/charts/column-chart'
import { formatCount } from '@/components/charts/format'
import { scanColumns, scanSeries } from '@/components/charts/scan-buckets'
import { SplitRows } from '@/components/charts/split-bar'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusLabel } from '@/components/status-label'
import { dayStart, formatClock, formatRangeWords, shortDay } from '@/libs/dates'
import { verdictLabels } from '@/libs/repositories/scanner'
import { DEFAULT_RISK_TYPES } from '@/libs/scan-reviews/defaults'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { quantity, type Bucket, type Counts, type ReviewOutcomeCounts, type ScanTrends, type SeverityTotals } from './data'

const severitySeries: Array<ChartSeries & { key: keyof SeverityTotals; labelKey: string }> = [
  { key: 'critical', label: '', labelKey: 'charts.severity.critical', tone: 's1' }, { key: 'high', label: '', labelKey: 'charts.severity.high', tone: 's2' },
  { key: 'medium', label: '', labelKey: 'charts.severity.medium', tone: 's3' }, { key: 'low', label: '', labelKey: 'charts.severity.low', tone: 's4' },
  { key: 'info', label: '', labelKey: 'charts.severity.info', tone: 'draft' },
]
const reviewSeries: Array<ChartSeries & { key: keyof ReviewOutcomeCounts; labelKey: string }> = [
  { key: 'safe', label: '', labelKey: 'charts.reviews.safe', tone: 'allow' }, { key: 'open', label: '', labelKey: 'charts.reviews.open', tone: 'review' },
  { key: 'risky', label: '', labelKey: 'charts.reviews.risky', tone: 'block' },
]
const riskNames = new Map(DEFAULT_RISK_TYPES.map(({ key, name }) => [key, name]))
const riskName = (key: string) => riskNames.get(key) ?? key.replace(/[-_]+/g, ' ').replace(/^./, (char) => char.toUpperCase())
const resultsSeries = () => [...scanSeries(), { key: 'nothing_to_scan', label: verdictLabels.nothing_to_scan, tone: 'draft' }]

function ChartSection({ name, count, action, children }: { name: string; count?: string; action?: ReactNode; children: ReactNode }) {
  return <section aria-label={name} className="trends-chart">
    <div className="trends-chart-heading"><h2>{name}{count && <>{' '}<small>{count}</small></>}</h2>{action}</div>
    {children}
  </section>
}

function Timeline({ name, subtitle, label, noun, unit, series, buckets, now, empty, footer }: {
  name: string; subtitle: string; label: string; noun: [string, string]; unit: ScanTrends['range']['unit']
  series: ChartSeries[]; buckets: Bucket[]; now: Date; empty: string; footer?: ReactNode
}) {
  const [table, setTable] = useState(false)
  const columns = scanColumns(unit, buckets, now)
  const hasData = columns.some(({ values }) => series.some(({ key }) => (values[key] ?? 0) > 0))
  return <ChartSection name={name} count={subtitle} action={hasData && <ChartTableToggle open={table} onToggle={() => setTable(!table)} />}>
    <div className="trends-plot">
      <ColumnChart label={label} noun={noun} unit={unit} series={series} columns={columns}
        empty={empty} table={table} onTableChange={setTable} hideToggle />
    </div>
    {footer}
  </ChartSection>
}

function Totals({ name, subtitle, series, counts, empty, children }: {
  name: string; subtitle: string; series: ChartSeries[]; counts: Counts; empty: string; children?: ReactNode
}) {
  return <ChartSection name={name} count={subtitle}>
    <BarRows label={name} headings={[name, 'Count']} rows={series.filter(({ key }) => counts[key] > 0)
      .map(({ key, label, tone }) => ({ key, name: label, tone, value: counts[key] }))} empty={empty} hideToggle />
    {children}
  </ChartSection>
}

export function TrendsCharts({ data, now, workspaceId, risk, setRisk, showReviews }: {
  data: ScanTrends; now: Date; workspaceId: string; risk: string | null; setRisk: (risk: string | null) => void; showReviews: boolean
}) {
  const { t } = useTranslation('reviews')
  const { range, results, severity, risk_types: riskTypes } = data
  const severityChartSeries = severitySeries.map((item) => ({ ...item, label: t(item.labelKey as 'charts.severity.critical') }))
  const reviewChartSeries = reviewSeries.map((item) => ({ ...item, label: t(item.labelKey as 'charts.reviews.safe') }))
  const review = showReviews ? data.reviews : null
  const few = results.total < 10
  const plain = range.unit === 'hour' || few
  const chosen = riskTypes.items.find(({ key }) => key === risk)
  const series = resultsSeries().filter(({ key }) => key !== 'nothing_to_scan' || results.counts.nothing_to_scan > 0)
    .map((item) => ({ ...item, previous: results.previous?.counts[item.key as keyof typeof results.counts] }))
  const selectedName = risk ? riskName(risk) : ''
  const shownSeries = risk ? [{ key: risk, label: selectedName, tone: 'later', previous: chosen?.previous_count ?? undefined }] : series
  const shownBuckets = risk ? riskTypes.buckets : results.buckets
  const label = risk ? t('charts.scansWithRisk', { risk: selectedName.toLowerCase() }) : t('charts.finishedScans')
  const subtitle = risk ? t('charts.ofScans', { count: formatCount(chosen?.count ?? 0), total: quantity(results.total, 'scan') }) : quantity(results.total, 'scan')
  const [table, setTable] = useState(false)
  const riskRows = risk && few ? scanColumns(range.unit, shownBuckets, now).filter(({ values }) => values[risk] > 0) : []
  const before = range.previous
  const cut = dayStart(range.workspace_started_date)
  const showCompact = few && !results.previous && range.unit !== 'hour' && !review?.total
  const reviewsSubtitle = review ? formatCount(review.total) : ''
  const severitySubtitle = quantity(severity.total, 'finding')
  const reviewNote = review && review.total > 0 && <p className="trends-notes trends-review-notes">
    {review.median_wait_seconds !== null && <span><Hourglass aria-hidden="true" />{t('charts.typicalWait')} <b>{waitTime(review.median_wait_seconds)}</b></span>}
    <span><CircleDot aria-hidden="true" />{t('charts.startedOnDates')}</span>
  </p>
  const reviewsChart = review && (plain || !review.total
    ? <Totals name={t('charts.reviewsTitle')} subtitle={reviewsSubtitle} series={reviewChartSeries} counts={review.counts} empty={t('charts.noReviews')}>{reviewNote}</Totals>
    : <Timeline name={t('charts.reviewsTitle')} subtitle={reviewsSubtitle} label={t('charts.reviewsByDay')} noun={[t('charts.reviewOne'), t('charts.reviewOther')]}
      unit={range.unit} series={reviewChartSeries} buckets={review.buckets} now={now} empty={t('charts.noReviews')} footer={reviewNote} />)
  const repositories = data.repositories.map((repo) => ({
    key: repo.repository_id, name: repo.repository_name, values: repo.counts,
    href: withWorkspaceId(`/repositories/${encodeURIComponent(repo.repository_id)}`, workspaceId),
    status: repo.disconnected ? <StatusLabel kind="off">{t('repositories.connections.disconnected')}</StatusLabel> : undefined,
  }))

  return <>
    <div className="trends-section trends-results">
      <ChartSection name={t('charts.results')} count={subtitle} action={!few && (!risk || Boolean(chosen?.count))
        && <ChartTableToggle open={table} onToggle={() => setTable(!table)} />}>
        {risk && <div className="trends-applied"><button type="button" aria-label={t('scanTrends.removeRepo', { name: selectedName })} onClick={() => setRisk(null)}>
          {selectedName}<X aria-hidden="true" />
        </button></div>}
        {few ? <>
          {!risk && !showCompact && <ChartLegend label={t('charts.finishedTotals')} items={series.map((item) => ({ ...item, value: results.counts[item.key as keyof typeof results.counts] }))} />}
          {risk ? (riskRows.length ? <ul className="trends-scans" aria-label={label}>{riskRows.map((column) =>
            <li key={column.key}><span>{column.tableLabel}</span><span>{quantity(column.values[risk], 'scan')}</span></li>)}</ul>
            : <p className="chart-note">{t('charts.noScansRisk')}</p>)
            : <ul className="trends-scans" aria-label={t('charts.finishedScans')}>{results.recent.map((scan) => {
              const date = new Date(scan.completed_at)
              const stamp = range.unit === 'hour' ? formatClock(scan.completed_at) : shortDay(date, now)
              return <li key={scan.id}>
                <ScannerVerdict verdict={scan.verdict} />
                <a href={withWorkspaceId(`/repositories/${encodeURIComponent(scan.repository_id)}/scans/${encodeURIComponent(scan.id)}`, workspaceId)}>
                  {scan.pr_title || (scan.pr_number ? `Pull request #${scan.pr_number}` : scan.repository_name)}
                </a>
                <span>{scan.repository_name}{scan.pr_number ? ` #${scan.pr_number}` : ''} <time dateTime={scan.completed_at}>{stamp}</time></span>
              </li>
            })}</ul>}
        </> : <ColumnChart label={label} noun={[t('charts.scanOne'), t('charts.scanOther')]} unit={range.unit} series={shownSeries}
          columns={scanColumns(range.unit, shownBuckets, now)} empty={t('charts.noScansRisk')} table={table} onTableChange={setTable} hideToggle />}
        <p className="trends-notes">
          {before && <span><ArrowUp aria-hidden="true" /><ArrowDown aria-hidden="true" />{t('charts.against', { range: formatRangeWords(before.from, before.to, now) })}</span>}
          {!before && !range.cut_at_workspace_start && range.unit !== 'hour' && !showCompact && <span><History aria-hidden="true" />{t('charts.nothingEarlier')}</span>}
          {range.cut_at_workspace_start && cut && <span><History aria-hidden="true" />{t('charts.workspaceStarted', { date: shortDay(cut, now) })}</span>}
        </p>
      </ChartSection>
    </div>
    {!showCompact && <div className={`trends-section${review ? ' trends-pair' : ''}`}>
      {plain || !severity.total
        ? <Totals name={t('charts.severityTitle')} subtitle={severitySubtitle} series={severityChartSeries} counts={severity.counts} empty={t('charts.noFindings')} />
        : <Timeline name={t('charts.severityTitle')} subtitle={severitySubtitle} label={t('charts.findingsBySeverity')} noun={[t('charts.findingOne'), t('charts.findingOther')]}
          unit={range.unit} series={severityChartSeries.filter(({ key }) => key !== 'info' || severity.counts.info > 0)
            .map((item) => ({ ...item, previous: severity.previous?.counts[item.key] }))}
          buckets={severity.buckets} now={now} empty={t('charts.noFindings')} />}
      {reviewsChart}
    </div>}
    <div className="trends-section trends-pair">
      <ChartSection name={t('charts.riskTypes')} action={before && <span className="chart-before-key"><i className="chart-mark" />{t('charts.before')}</span>}>
        <BarRows label={t('charts.riskTypes')} headings={[t('charts.riskType'), t('charts.scans')]}
          selection={{ key: risk, onSelect: (key) => setRisk(key === risk ? null : key) }}
          beforeLabel={before ? t('charts.before') : undefined} hideBeforeLabel rows={riskTypes.items.map(({ key, count, previous_count }) => ({
            key, name: riskName(key), value: count, tone: 'later', before: previous_count ?? undefined,
          }))} empty={t('charts.noneFound')} hideToggle />
      </ChartSection>
      <ChartSection name={t('charts.byRepository')}>
        <SplitRows label={t('charts.byRepository')} nameHeading={t('repositories.title')}
          series={data.repositories.some((repo) => repo.counts.nothing_to_scan > 0) ? resultsSeries() : scanSeries()}
          rows={repositories} legendCounts={false} hideToggle />
      </ChartSection>
    </div>
    {(!showCompact || results.untrusted_count > 0) && <p className="trends-footer"><GitBranch aria-hidden="true" />{t('charts.eachCommit')}
      {results.untrusted_count > 0 && ` ${t(results.untrusted_count === 1 ? 'charts.unconfirmedOne' : 'charts.unconfirmedOther', { count: formatCount(results.untrusted_count) })}`}
    </p>}
  </>
}

function waitTime(seconds: number) {
  if (seconds >= 86_400) return quantity(Math.round(seconds / 86_400), 'day')
  if (seconds >= 3600) return quantity(Math.round(seconds / 3600), 'hour')
  if (seconds >= 60) return quantity(Math.round(seconds / 60), 'minute')
  return quantity(Math.round(seconds), 'second')
}

export function TrendsLoading({ showReviews }: { showReviews: boolean }) {
  const { t } = useTranslation('reviews')
  return <div role="status" aria-label={t('charts.loading')}>
    <div className="trends-section trends-results"><ChartSection name={t('charts.results')}><Skeleton className="trends-tall-skeleton" /></ChartSection></div>
    <div className={`trends-section${showReviews ? ' trends-pair' : ''}`}>
      <ChartSection name={t('charts.severityTitle')}><Skeleton className="trends-plot-skeleton" /></ChartSection>
      {showReviews && <ChartSection name={t('charts.reviewsTitle')}><Skeleton className="trends-plot-skeleton" /></ChartSection>}
    </div>
    <div className="trends-section trends-pair">{['Risk types', 'By repository'].map((name) => <ChartSection key={name} name={name}>
      {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="trends-row-skeleton" />)}
    </ChartSection>)}</div>
  </div>
}
