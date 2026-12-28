import { addDays, dayDiff, dayStart, previousRange, type ResolvedChartRange } from '@/libs/dates'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { mockScenario } from '@/libs/repositories/mock-scanner'
import type { ScanBucket, VerdictCounts } from '@/components/charts/scan-buckets'
import type { Bucket, Counts, RecentScan, RepositoryOption, ReviewOutcomeCounts, ScanTrends, SeverityTotals, TotalBucket } from './data'

const emptyVerdicts = (): VerdictCounts => ({ allow: 0, review: 0, block: 0, error: 0, nothing_to_scan: 0 })
const emptySeverities = (): SeverityTotals => ({ critical: 0, high: 0, medium: 0, low: 0, info: 0 })
const emptyReviews = (): ReviewOutcomeCounts => ({ safe: 0, open: 0, risky: 0 })
const verdicts = ['allow', 'allow', 'allow', 'allow', 'review', 'review', 'block', 'error'] as const
const risks = ['excessive-permission', 'hidden-instructions', 'supply-chain', 'data-exfiltration', 'prompt-injection', 'dangerous-command']
const severities = ['critical', 'high', 'medium', 'low'] as const
const titles = ['Update support workflow', 'Add refund guide', 'Refresh repository settings', 'Update documentation']
const sum = (counts: Counts) => Object.values(counts).reduce((total, value) => total + value, 0)
const RISK_TYPE_LIMIT = 50

export async function readMockTrends(range: ResolvedChartRange, ids: readonly string[], canReview: boolean, repositories: RepositoryOption[]): Promise<ScanTrends> {
  const scenario = mockScenario('scan-trends')
  await simulateMockLoading('scan-trends')
  failMockRequest('scan-trends')
  if (scenario === 'error') throw new Error('Scan trends could not load.')

  // Sample history starts on a fixed day so the same date address always reads the same scans.
  const few = scenario === 'few'
  const start = few ? '2026-12-26' : '2026-03-12'
  const before = range.to < start
  const from = range.from < start ? start : range.from
  const previous = previousRange(range.from, range.to, start)
  const selected = repositories.filter((repo) => !ids.length || ids.includes(repo.id))
  const buckets = new Map<string, ScanBucket>()
  const severity = new Map<string, TotalBucket<SeverityTotals>>()
  const risk = new Map<string, Bucket>()
  const reviews = new Map<string, TotalBucket<ReviewOutcomeCounts>>()
  const repositoryTotals = new Map(selected.map(({ id, name, disconnected }) => [id, {
    repository_id: id, repository_name: name, disconnected: Boolean(disconnected), counts: emptyVerdicts(), total: 0,
  }]))
  const recent: RecentScan[] = []
  const results = emptyVerdicts()
  const previousResults = emptyVerdicts()
  const severityTotals = emptySeverities()
  const previousSeverity = emptySeverities()
  const riskTotals: Counts = {}
  const riskFindingTotals: Counts = {}
  const previousRisk: Counts = {}
  const previousRiskFindings: Counts = {}
  const reviewTotals = emptyReviews()
  let untrusted = 0

  function slot(day: string, hour: number) {
    const date = dayStart(day)!
    if (range.bucket === 'hour') {
      const hh = String(hour).padStart(2, '0')
      return { start: `${day}T${hh}:00`, end: `${day}T${hh}:59`, hour }
    }
    if (range.bucket === 'week') {
      const monday = addDays(day, -((date.getDay() + 6) % 7))
      return { start: monday, end: addDays(monday, 6), hour: null }
    }
    if (range.bucket === 'month') {
      const first = day.slice(0, 8) + '01'
      const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
      return { start: first, end: day.slice(0, 8) + last, hour: null }
    }
    return { start: day, end: day, hour: null }
  }

  function addSlot(day: string, hour: number) {
    const bucket = slot(day, hour)
    const key = `${bucket.start}:${bucket.hour ?? ''}`
    if (!buckets.has(key)) {
      buckets.set(key, { ...bucket, counts: emptyVerdicts(), total: 0 })
      severity.set(key, { ...bucket, counts: emptySeverities(), total: 0 })
      risk.set(key, { ...bucket, counts: {} })
      reviews.set(key, { ...bucket, counts: emptyReviews(), total: 0 })
    }
    return key
  }

  function populate(first: string, last: string, prior: boolean) {
    for (let day = first; day <= last; day = addDays(day, 1)) {
      const index = dayDiff(start, day) ?? 0
      if (!prior) {
        if (range.bucket === 'hour') for (let hour = 0; hour < 24; hour++) addSlot(day, hour)
        else addSlot(day, 0)
      }
      if (scenario === 'empty' || !repositories.length || (few && day !== range.to)) continue
      const count = few ? 3 : index % 13 === 4 ? 12 : index % 8
      for (let scan = 0; scan < count; scan++) {
        const repo = repositories[(index + scan) % repositories.length]
        const repository = repositoryTotals.get(repo.id)
        if (!repository) continue
        const verdict = verdicts[(index + 3 * scan) % verdicts.length]
        const type = risks[(index + scan) % risks.length]
        const level = severities[(index + scan) % severities.length]
        const finding = verdict === 'review' || verdict === 'block' || scan === 0
        const hour = 8 + scan
        if (prior) {
          previousResults[verdict]++
          if (finding) {
            if (type !== 'scanner') {
              previousRisk[type] = (previousRisk[type] ?? 0) + 1
              previousRiskFindings[type] = (previousRiskFindings[type] ?? 0) + 1
            }
            previousSeverity[level]++
          }
          continue
        }
        const key = addSlot(day, hour)
        const bucket = buckets.get(key)!
        bucket.total++
        bucket.counts[verdict]++
        results[verdict]++
        repository.total++
        repository.counts[verdict]++
        if (scan === 0 && index % 9 === 0) untrusted++
        if (finding) {
          const sevBucket = severity.get(key)!
          sevBucket.total++
          sevBucket.counts[level]++
          severityTotals[level]++
          if (type !== 'scanner') {
            const types = risk.get(key)!.counts
            types[type] = (types[type] ?? 0) + 1
            riskTotals[type] = (riskTotals[type] ?? 0) + 1
            riskFindingTotals[type] = (riskFindingTotals[type] ?? 0) + 1
          }
        }
        if (canReview && !few && verdict === 'review') {
          const status = (['safe', 'open', 'risky'] as const)[index % 3]
          const revBucket = reviews.get(key)!
          revBucket.total++
          revBucket.counts[status]++
          reviewTotals[status]++
        }
        recent.push({
          id: `${day}-${scan}`,
          repository_id: repo.id,
          repository_name: repo.name,
          pr_number: 100 + scan,
          pr_title: titles[scan % titles.length],
          head_sha: `${day.replaceAll('-', '')}${String(scan).padStart(4, '0')}`.padEnd(40, '0'),
          verdict,
          completed_at: new Date(`${day}T${String(hour).padStart(2, '0')}:15:00`).toISOString(),
          finding_count_total: finding ? 1 : 0,
          severity_counts: finding ? { [level]: 1 } : {},
        })
        if (recent.length > 9) recent.shift()
      }
    }
  }

  if (!before) populate(from, range.to, false)
  if (previous) populate(previous.from, previous.to, true)
  const totalResults = sum(results)
  const totalReviews = sum(reviewTotals)
  const riskItems = [...new Set([...Object.keys(riskTotals), ...Object.keys(previousRisk)])]
    .filter((key) => key !== 'scanner')
    .map((key) => ({
      key,
      count: riskTotals[key] ?? 0,
      finding_count: riskFindingTotals[key] ?? 0,
      previous_count: previous ? previousRisk[key] ?? 0 : null,
      previous_finding_count: previous ? previousRiskFindings[key] ?? 0 : null,
    }))
    .sort((a, b) => (b.count - a.count)
      || (b.finding_count - a.finding_count)
      || ((b.previous_count ?? 0) - (a.previous_count ?? 0))
      || a.key.localeCompare(b.key))
    .slice(0, RISK_TYPE_LIMIT)
  const keptRiskKeys = new Set(riskItems.map(({ key }) => key))
  const riskBuckets = [...risk.values()].map((bucket) => ({
    ...bucket,
    counts: Object.fromEntries(Object.entries(bucket.counts).filter(([key]) => keptRiskKeys.has(key))),
  }))
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const startedAt = dayStart(start)?.toISOString() ?? `${start}T00:00:00.000Z`
  return {
    mockHasHistory: scenario !== 'empty' && repositories.length > 0,
    range: {
      from: range.from,
      to: range.to,
      time_zone: zone,
      days: range.days,
      unit: range.bucket,
      workspace_started_at: startedAt,
      workspace_started_date: start,
      effective_from: before ? null : from,
      before_workspace_start: before,
      cut_at_workspace_start: range.from < start && !before,
      previous,
    },
    repository_ids: [...ids],
    results: {
      total: totalResults,
      counts: results,
      buckets: [...buckets.values()],
      recent: totalResults >= 1 && totalResults <= 9 ? recent.reverse() : [],
      untrusted_count: untrusted,
      previous: previous ? { from: previous.from, to: previous.to, counts: previousResults, total: sum(previousResults), untrusted_count: 0 } : null,
    },
    severity: {
      total: sum(severityTotals),
      counts: severityTotals,
      buckets: [...severity.values()],
      previous: previous ? { from: previous.from, to: previous.to, total: sum(previousSeverity), counts: previousSeverity } : null,
    },
    risk_types: {
      items: riskItems,
      buckets: riskBuckets,
    },
    repositories: [...repositoryTotals.values()]
      .filter((repo) => repo.total)
      .sort((a, b) => (b.total - a.total)
        || a.repository_name.toLowerCase().localeCompare(b.repository_name.toLowerCase())
        || a.repository_id.localeCompare(b.repository_id)),
    reviews: canReview ? {
      total: totalReviews,
      counts: reviewTotals,
      buckets: [...reviews.values()],
      median_wait_seconds: totalReviews ? 86400 : null,
    } : null,
  }
}
