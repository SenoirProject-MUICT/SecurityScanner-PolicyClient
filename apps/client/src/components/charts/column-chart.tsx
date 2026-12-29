import { useTranslation } from 'react-i18next'
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/libs/utils'
import { ChartLegend } from './chart-legend'
import { ChartState, type ChartStateProps, type LittleData } from './chart-state'
import { ChartTable, ChartTableToggle } from './chart-table'
import { useTableView } from './use-table-view'
import { formatCount } from './format'
import type { BucketUnit } from './scan-buckets'
import './charts.css'

/** `tone` picks the fill: the class `chart-fill-<tone>`. */
export type ChartSeries = { key: string; label: string; tone: string; previous?: number | null }

export type ChartColumn = {
  key: string
  /** Short text under the column. */
  tick: string
  /** Full name of the period, for the tooltip and screen readers. */
  label: string
  tableLabel: string
  values: Record<string, number>
  /** Replaces the screen-reader name built from `label` and the values. */
  name?: string
}

export type ColumnChartProps = ChartStateProps & {
  /** Names the chart and its table. */
  label: string
  /** Names the list of totals; `<label> totals` when not set. */
  legendLabel?: string
  /** One and many of what is counted. */
  noun: [string, string]
  unit: BucketUnit
  series: ChartSeries[]
  columns: ChartColumn[]
  little?: LittleData
  /** Which tick texts show, on a wide and a narrow screen. */
  tickShown?: (index: number, count: number) => { wide: boolean; narrow: boolean }
  /** The values of the gridlines, lowest (0) to highest. */
  yTicks?: (max: number) => number[]
  /** The tooltip and the day detail list every series, zeros included. */
  detailZeros?: boolean
  /** Hour and day tables leave quiet rows out unless this is set. */
  tableAllRows?: boolean
  tableTotalColumn?: boolean
  /** Keeps the chart on screen and opens the table under it. */
  tableBelow?: boolean
  toggleText?: { show: string; hide: string }
  toggleClassName?: string
  table?: boolean
  onTableChange?: (table: boolean) => void
  /** Set when the caller places its own `ChartTableToggle`. */
  hideToggle?: boolean
  footer?: ReactNode
  className?: string
  style?: CSSProperties
}

const UNIT_KEYS: Record<BucketUnit, 'charts.unit.hour' | 'charts.unit.day' | 'charts.unit.week' | 'charts.unit.month'> = { hour: 'charts.unit.hour', day: 'charts.unit.day', week: 'charts.unit.week', month: 'charts.unit.month' }
const UNIT_LOWER_KEYS: Record<BucketUnit, 'charts.unitLower.hour' | 'charts.unitLower.day' | 'charts.unitLower.week' | 'charts.unitLower.month'> = { hour: 'charts.unitLower.hour', day: 'charts.unitLower.day', week: 'charts.unitLower.week', month: 'charts.unitLower.month' }

/** Round steps (1, 2, 2.5, 5, 10 …), at most about four of them. */
function niceTicks(max: number) {
  const rough = Math.max(2, max) / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = Math.max(1, ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= rough && Number.isInteger(factor * power)) ?? 10) * power)
  const count = Math.max(2, Math.ceil(max / step))
  return Array.from({ length: count + 1 }, (_, index) => index * step)
}

function defaultTickShown(unit: BucketUnit) {
  return (index: number, count: number) => {
    if (unit === 'hour') return { wide: index % 3 === 0, narrow: index % 6 === 0 }
    if (unit === 'month') return { wide: true, narrow: count < 11 || index % 2 === 0 }
    return {
      wide: count > 20 ? index % 4 === 1 : count > 9 ? index % 2 === 0 : true,
      narrow: count > 20 ? index % 7 === 1 : count > 9 ? index % 2 === 0 : true,
    }
  }
}

export function ColumnChart({
  label, legendLabel, noun, unit, series, columns, loading, error, empty, little, tickShown, yTicks = niceTicks, detailZeros,
  tableAllRows, tableTotalColumn, tableBelow, toggleText, toggleClassName, table, onTableChange, hideToggle, footer, className, style,
}: ColumnChartProps) {
  const { t } = useTranslation('reviews')
  const id = useId()
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [showTable, toggleTable] = useTableView(table, onTableChange)
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  const sum = (values: Record<string, number>) => series.reduce((total, item) => total + (values[item.key] ?? 0), 0)
  const columnTotals = columns.map((column) => sum(column.values))
  const totals = series.map((item) => columns.reduce((total, column) => total + (column.values[item.key] ?? 0), 0))
  const total = totals.reduce((all, value) => all + value, 0)
  const ticks = yTicks(columnTotals.reduce((max, value) => Math.max(max, value), 0))
  const top = ticks[ticks.length - 1]
  const shown = tickShown ?? defaultTickShown(unit)

  const found = columns.findIndex((column) => column.key === activeKey)
  const active = found >= 0 ? columns[found] : null
  const focusIndex = found >= 0 ? found : columns.length - 1
  const position = (found + 0.5) / columns.length
  const align = position < 0.2 ? 'start' : position > 0.8 ? 'end' : 'center'

  function onKeyDown(event: KeyboardEvent, index: number) {
    if (event.key === 'Escape') return setActiveKey(null)
    const next = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowDown: index + 1, Home: 0, End: columns.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const target = Math.min(columns.length - 1, Math.max(0, next))
    // At an edge the focus does not move, so no focus event would bring the tooltip back after Escape.
    setActiveKey(columns[target].key)
    refs.current[target]?.focus()
  }

  function detail(column: ChartColumn) {
    const items = detailZeros ? series : series.filter((item) => (column.values[item.key] ?? 0) > 0)
    const count = sum(column.values)
    return <>
      <span className="chart-detail-head"><strong>{column.label}</strong> · {formatCount(count)} {count === 1 ? noun[0] : noun[1]}</span>
      <span className="chart-detail-rows">
        {items.length === 0 ? t('charts.noNoun', { noun: noun[1] }) : items.map((item) => <span className="chart-detail-row" key={item.key} data-category={item.key}>
          <span className={`chart-swatch chart-fill-${item.tone}`} aria-hidden="true" />
          {item.label} <strong>{formatCount(column.values[item.key] ?? 0)}</strong>
        </span>)}
      </span>
    </>
  }

  function name(column: ChartColumn) {
    if (column.name) return column.name
    const said = series.filter((item) => (column.values[item.key] ?? 0) > 0).map((item) => `${item.label} ${formatCount(column.values[item.key])}`)
    return `${column.label}: ${said.join(', ') || t('charts.noNounLower', { noun: noun[1] })}`
  }

  const tableRows = columns.filter((_, index) => tableAllRows || unit === 'week' || unit === 'month' || columnTotals[index] > 0)
  const isLittle = little && total > 0 && total < little.below
  // Room for the widest axis number, so large ones are never cut off.
  const gutter = Math.max(30, formatCount(top).length * 7 + 10)

  return <div className={cn('chart', className)} style={{ ...style, '--chart-gutter': `${gutter}px` } as CSSProperties}>
    <ChartState label={label} loading={loading} error={error} empty={empty} hasData={total > 0} skeleton="columns">
      {isLittle ? <>
        {little.content}
        <p className="chart-note">{little.note}</p>
      </> : <>
        <ChartLegend label={legendLabel ?? t('charts.totals', { label })} items={series.map((item, index) => ({ ...item, value: totals[index] }))} />
        {(tableBelow || !showTable) && <div
          className="chart-plot"
          onMouseLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setActiveKey(null) }}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setActiveKey(null) }}
        >
          {ticks.map((value) => <div className="chart-grid" key={value} aria-hidden="true" style={{ bottom: `${(value / top) * 100}%` }}>
            <span className="chart-grid-label">{formatCount(value)}</span>
          </div>)}
          <div className="chart-columns" role="group" aria-label={t('charts.useArrows', { label, unit: t(UNIT_LOWER_KEYS[unit]) })}>
            {columns.map((column, index) => {
              const segments = series.filter((item) => (column.values[item.key] ?? 0) > 0)
              const tick = shown(index, columns.length)
              return <button
                key={column.key}
                ref={(element) => { refs.current[index] = element }}
                type="button"
                className={cn('chart-column', found === index && 'is-active')}
                aria-label={name(column)}
                aria-describedby={found === index ? `${id}-tooltip` : undefined}
                tabIndex={index === focusIndex ? 0 : -1}
                data-key={column.key}
                data-total={columnTotals[index]}
                {...Object.fromEntries(series.map((item) => [`data-${item.key}`, column.values[item.key] ?? 0]))}
                onFocus={() => setActiveKey(column.key)}
                onMouseEnter={() => setActiveKey(column.key)}
                onClick={() => setActiveKey(column.key)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {segments.map((item, segment) => <span
                  key={item.key}
                  className={cn('chart-segment', `chart-fill-${item.tone}`, segment === segments.length - 1 && 'is-top')}
                  data-segment-category={item.key}
                  data-segment-value={column.values[item.key]}
                  style={{ '--share': `${(column.values[item.key] / top) * 100}%` } as CSSProperties}
                />)}
                {(tick.wide || tick.narrow) && <span className={cn('chart-tick', !tick.wide && 'is-narrow-only', !tick.narrow && 'is-wide-only')} aria-hidden="true">{column.tick}</span>}
              </button>
            })}
          </div>
          {active && <div id={`${id}-tooltip`} role="tooltip" className={`chart-tooltip is-${align}`} style={{ left: `${position * 100}%` }}>{detail(active)}</div>}
        </div>}
        {active && (tableBelow || !showTable) && <div className="chart-detail" data-testid="chart-day-detail" aria-hidden="true">{detail(active)}</div>}
        {!hideToggle && <ChartTableToggle open={showTable} onToggle={toggleTable} controls={showTable ? `${id}-table` : undefined} text={toggleText} className={toggleClassName} />}
        {showTable && <ChartTable
          id={`${id}-table`}
          label={label}
          headings={[t(UNIT_KEYS[unit]), ...series.map((item) => item.label), ...(tableTotalColumn ? [t('charts.total')] : [])]}
          rows={tableRows.map((column) => ({ key: column.key, cells: [column.tableLabel, ...series.map((item) => formatCount(column.values[item.key] ?? 0)), ...(tableTotalColumn ? [formatCount(sum(column.values))] : [])] }))}
          total={[t('charts.total'), ...totals.map(formatCount), ...(tableTotalColumn ? [formatCount(total)] : [])]}
        />}
        {footer}
      </>}
    </ChartState>
  </div>
}
