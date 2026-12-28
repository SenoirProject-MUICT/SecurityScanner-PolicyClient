import type { CSSProperties } from 'react'
import { ColumnChart, type ChartColumn, type ChartSeries } from '@/components/charts/column-chart'
import { ACTIVITY_CATEGORIES, CATEGORY_LABELS, type ActivityModel } from './activity-model'

const series: ChartSeries[] = ACTIVITY_CATEGORIES.map((key) => ({ key, label: CATEGORY_LABELS[key], tone: `policy-${key}` }))

function niceMax(value: number) {
  return value <= 2 ? 2 : Math.ceil(value / 4) * 4
}

/** The policy changes of the last 7, 30 or 90 days, on the shared column chart. */
export function PolicyChangesChart({ model }: { model: ActivityModel }) {
  const { rangeDays } = model
  const columns: ChartColumn[] = model.days.map((day) => ({
    key: day.key, tick: day.axisLabel, label: day.fullLabel, tableLabel: day.fullLabel, values: day.counts, name: day.accessibleLabel,
  }))
  // Every tick counts back from today, so the newest day is always named.
  const step = rangeDays <= 7 ? 1 : rangeDays <= 30 ? 5 : 15
  const bars = rangeDays <= 7 ? { max: 28, share: '36%' } : { max: rangeDays <= 30 ? 10 : 4, share: '64%' }

  return <ColumnChart
    className="ov-policy-chart"
    style={{ '--chart-bar-max': `${bars.max}px`, '--chart-bar-share': bars.share } as CSSProperties}
    label={`Policy changes per day for the last ${rangeDays} days`}
    legendLabel={`Change totals for the last ${rangeDays} days`}
    noun={['change', 'changes']}
    unit="day"
    series={series}
    columns={columns}
    tickShown={(index, count) => {
      const shown = (count - 1 - index) % step === 0
      return { wide: shown, narrow: shown }
    }}
    yTicks={(max) => [0, niceMax(max) / 2, niceMax(max)]}
    detailZeros
    tableAllRows
    tableTotalColumn
    tableBelow
    toggleText={{ show: 'View as table', hide: 'Hide table' }}
    toggleClassName="ov-text-toggle"
    empty={<div className="ov-chart-empty">
      <p className="ov-empty-title">No policy changes in the last {rangeDays} days.</p>
      <p className="ov-empty-note">Policies added, removed, saved as draft or scheduled will show up here.</p>
    </div>}
  />
}
