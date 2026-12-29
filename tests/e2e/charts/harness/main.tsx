import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@/libs/i18n'
import { ThemeProvider } from 'next-themes'
import './harness.css'
import '../../../../apps/client/src/App.css'
import '../../../../apps/client/src/focus.css'
import { BarRows } from '@/components/charts/bar-rows'
import { ColumnChart } from '@/components/charts/column-chart'
import { scanColumns, scanSeries, type ScanBucket, type BucketUnit } from '@/components/charts/scan-buckets'
import { SplitBar, SplitRows } from '@/components/charts/split-bar'
import { StatusLabel, type StatusKind } from '@/components/status-label'
import { TypeSafeLogo } from '@/components/typesafe-logo'

const params = new URLSearchParams(window.location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
const view = params.get('view') ?? 'day'

const counts = (allow = 0, review = 0, block = 0, error = 0) => ({ allow, review, block, error, nothing_to_scan: 0 })
const bucket = (start: string, end: string, hour: number | null, c: ReturnType<typeof counts>): ScanBucket =>
  ({ start, end, hour, total: c.allow + c.review + c.block + c.error, counts: c })
const pad = (n: number) => String(n).padStart(2, '0')

const BUCKETS: Record<BucketUnit, ScanBucket[]> = {
  hour: Array.from({ length: 24 }, (_, h) => bucket(`2026-12-27T${pad(h)}:00`, `2026-12-27T${pad(h)}:59`, h,
    h === 9 ? counts(3, 1) : h === 14 ? counts(5, 0, 2, 1) : counts())),
  // Tue 1 Dec to Thu 10 Dec.
  day: Array.from({ length: 10 }, (_, i) => bucket(`2026-12-${pad(i + 1)}`, `2026-12-${pad(i + 1)}`, null,
    i === 0 ? counts(2, 1) : i === 4 ? counts(4, 0, 1) : i === 9 ? counts(1, 0, 0, 2) : counts())),
  week: [
    bucket('2026-10-28', '2026-11-01', null, counts(5, 1)),
    bucket('2026-11-02', '2026-11-08', null, counts()),
    bucket('2026-11-30', '2026-12-06', null, counts(7, 2, 1, 1)),
  ],
  month: [
    bucket('2025-12-28', '2025-12-31', null, counts(1)),
    bucket('2026-01-01', '2026-01-31', null, counts(20, 4, 2, 1)),
    bucket('2026-02-01', '2026-02-28', null, counts(11, 1)),
  ],
}

// A fixed "today", so the words do not change when the year does.
const NOW = new Date(2026, 11, 28)
const PAST = [bucket('2025-12-29', '2025-12-30', null, counts(2)), bucket('2025-12-31', '2025-12-31', null, counts(1))]

function Scans() {
  const [failed, setFailed] = useState(view === 'error' || view === 'stale')
  const unit: BucketUnit = view === 'past' ? 'week' : view === 'hour' || view === 'week' || view === 'month' ? view : 'day'
  let buckets = view === 'past' ? PAST : BUCKETS[unit]
  if (view === 'empty') buckets = buckets.map((b) => ({ ...b, total: 0, counts: counts() }))
  if (view === 'huge') buckets = buckets.map((b) => ({ ...b, total: b.total * 1_000_000, counts: counts(b.counts.allow * 1_000_000, b.counts.review * 1_000_000, b.counts.block * 1_000_000, b.counts.error * 1_000_000) }))
  if (view === 'error') buckets = failed ? [] : buckets
  return <ColumnChart
    label="Finished scans"
    noun={['scan', 'scans']}
    unit={unit}
    columns={scanColumns(unit, buckets, NOW)}
    series={scanSeries(view === 'day' ? { allow: 3, review: 3, block: 1, error: 0 } : undefined)}
    loading={view === 'loading'}
    error={failed ? { message: 'Scans could not load.', onRetry: () => setFailed(false) } : undefined}
    empty="No scans on these dates."
    little={view === 'little' ? { below: 100, note: 'The chart starts at 100 scans', content: <ul><li><StatusLabel kind="on">Allowed</StatusLabel> Fix opening hours</li></ul> } : undefined}
  />
}

const STATUS_KINDS: StatusKind[] = ['on', 'wait', 'attn', 'bad', 'err', 'off', 'no', 'lock', 'draft', 'later', 'run', 'merged', 'open', 'first']
// Rows with numbers of very different widths, to check that every bar uses one scale.
const SCALES: Record<string, number[]> = { close: [1000, 999, 100, 0], wide: [1_000_000, 5, 100_000, 0] }

function Scale({ values }: { values: number[] }) {
  const rows = values.map((value, index) => ({ key: `r${index}`, name: `Row ${index}`, value, tone: 'later' }))
  return <>
    <section aria-label="Plain bars"><BarRows label="Plain bars" headings={['Row', 'Value']} rows={rows} /></section>
    <section aria-label="Bars with before"><BarRows label="Bars with before" headings={['Row', 'Value']} beforeLabel="Before"
      rows={rows.map((row, index) => ({ ...row, before: index === 1 ? 0 : row.value }))} /></section>
    <section aria-label="Split rows"><SplitRows label="Split rows" nameHeading="Row" series={SEVERITY.slice(0, 2)}
      rows={values.map((value, index) => ({ key: `r${index}`, name: `Row ${index}`, values: { critical: Math.floor(value / 2), high: Math.ceil(value / 2) } }))} /></section>
  </>
}

const HUGE = view === 'huge'
const LONG = view === 'long'
const name = (short: string) => LONG ? `${short}-with-a-very-long-repository-name-that-keeps-going-and-going-without-any-break` : short

const SEVERITY = [
  { key: 'critical', label: 'Critical', tone: 's1' },
  { key: 'high', label: 'High', tone: 's2' },
  { key: 'medium', label: 'Medium', tone: 's3' },
  { key: 'low', label: 'Low', tone: 's4' },
]

function Rows() {
  const times = HUGE ? 1_000_000 : 1
  const state = { loading: view === 'loading', error: view === 'error' ? { message: 'Reviews could not load.', onRetry: () => {} } : undefined }
  return <>
    <section aria-label="Reviews waiting">
      <BarRows label="Reviews waiting" headings={['Wait', 'Reviews']} {...state} empty="None waiting"
        rows={view === 'empty' ? [] : [
          { key: 'a', name: 'Under 1 day', value: 1 * times, tone: 'review' },
          { key: 'b', name: name('1 to 2 days'), value: 3 * times, tone: 'review' },
          { key: 'c', name: '7 days or more', value: 0, tone: 'review' },
        ]} />
    </section>
    <section aria-label="Risk types">
      <BarRows label="Risk types" headings={['Risk type', 'Findings']} beforeLabel="Before"
        rows={[
          { key: 'p', name: 'Excessive permission', value: 13 * times, before: 6 * times, tone: 'later' },
          { key: 'q', name: 'Prompt injection', value: 0, before: 2, tone: 'later' },
        ]} />
    </section>
    <section aria-label="Ending soon">
      <BarRows label="Ending in the next 90 days" headings={['Policy', 'Days left']} max={90}
        rows={[{ key: 'h', name: name('Holiday returns'), value: 4, tone: 'review', end: <StatusLabel kind="attn">4 days</StatusLabel>, valueText: '4 days', href: '#holiday' }]} />
    </section>
    <section aria-label="Repositories">
      <SplitRows label="Findings in open pull requests" nameHeading="Repository" series={SEVERITY} {...state} empty="No repositories"
        rows={view === 'empty' ? [] : [
          { key: 's', name: name('support-skills'), values: { critical: 1 * times, high: 4 * times, medium: 4 * times, low: 1 * times }, status: <StatusLabel kind="on">Active</StatusLabel> },
          { key: 'z', name: 'quiet-repo', values: { critical: 0, high: 0, medium: 0, low: 0 }, status: <StatusLabel kind="on">Active</StatusLabel> },
          { key: 'n', name: 'store-locator', values: null, emptyText: 'Not scanned', status: <StatusLabel kind="off">No scanner</StatusLabel> },
        ]} />
    </section>
    <section aria-label="Policies">
      <SplitBar label="Policies" nameHeading="State" valueHeading="Policies" {...state} empty="No policies"
        parts={view === 'empty' ? [] : [
          { key: 'on', label: 'On', value: 24 * times, tone: 'allow', status: 'on' },
          { key: 'wait', label: 'Waiting', value: 2, tone: 'review', status: 'wait' },
          { key: 'off', label: 'Off', value: 0, tone: 'draft', status: 'off' },
        ]} />
    </section>
    <section aria-label="Status words">
      <ul>{STATUS_KINDS.map((kind) => <li key={kind} data-kind={kind}><StatusLabel kind={kind}>{kind}</StatusLabel></li>)}</ul>
      <p><TypeSafeLogo /> TypeSafe key missing</p>
    </section>
  </>
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider attribute="class" enableSystem={false} forcedTheme={theme}>
    <main style={{ minHeight: '100svh', maxWidth: 720, margin: '0 auto', padding: 20, background: 'var(--surface-panel)', color: 'var(--text-primary)', display: 'grid', alignContent: 'start', gap: 28, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <h1>Chart parts</h1>
      {SCALES[view] ? <Scale values={SCALES[view]} /> : <>
        <section aria-label="Scans"><Scans /></section>
        <Rows />
      </>}
    </main>
  </ThemeProvider>,
)
