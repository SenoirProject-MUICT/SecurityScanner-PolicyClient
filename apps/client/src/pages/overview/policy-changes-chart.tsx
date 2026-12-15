import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis, type BarShapeProps } from 'recharts'
import { ChartContainer, type ChartConfig } from '@/components/ui/chart'
import { ACTIVITY_CATEGORIES, CATEGORY_LABELS, type ActivityCategory, type ActivityDay, type ActivityModel } from './activity-model'

const chartConfig = {
  active: { label: CATEGORY_LABELS.active, color: 'var(--success-text)' },
  draft: { label: CATEGORY_LABELS.draft, color: 'var(--warning-text)' },
  scheduled: { label: CATEGORY_LABELS.scheduled, color: 'var(--info-text)' },
  inactive: { label: CATEGORY_LABELS.inactive, color: 'var(--text-muted)' },
} satisfies ChartConfig

type ChartRow = {
  key: string
  axisLabel: string
  fullLabel: string
  total: number
} & Record<ActivityCategory, number>

function toRow(day: ActivityDay): ChartRow {
  return { key: day.key, axisLabel: day.axisLabel, fullLabel: day.fullLabel, total: day.total, ...day.counts }
}

function niceMax(value: number) {
  if (value <= 1) return 2
  if (value <= 2) return 2
  if (value <= 4) return 4
  return Math.ceil(value / 4) * 4
}

function renderSegment(props: BarShapeProps, category: ActivityCategory) {
  const row = props.payload as ChartRow | undefined
  const value = row?.[category] ?? 0
  if (!row || value <= 0 || !props.width || !props.height) return null
  const radius = Math.min(2, props.width / 2)
  return <g key={`${row.key}-${category}`}>
    <rect className="ov-chart-segment" data-segment-day={row.key} data-segment-category={category} data-segment-value={value} x={props.x} y={props.y} width={props.width} height={props.height} rx={radius} fill={`var(--color-${category})`} />
    {category !== 'active' && <rect x={props.x} y={props.y} width={props.width} height={props.height} rx={radius} fill={`url(#ov-pat-${category})`} pointerEvents="none" />}
  </g>
}

export function ChartPatternDefs() {
  return <svg className="ov-pattern-defs" aria-hidden="true" focusable="false" width="0" height="0">
    <defs>
      <pattern id="ov-pat-draft" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="5" stroke="var(--ov-pattern-ink)" strokeWidth="2" />
      </pattern>
      <pattern id="ov-pat-scheduled" width="6" height="6" patternUnits="userSpaceOnUse">
        <circle cx="1.5" cy="1.5" r="1.05" fill="var(--ov-pattern-ink)" />
        <circle cx="4.5" cy="4.5" r="1.05" fill="var(--ov-pattern-ink)" />
      </pattern>
      <pattern id="ov-pat-inactive" width="4" height="4" patternUnits="userSpaceOnUse">
        <line x1="0" y1="2" x2="4" y2="2" stroke="var(--ov-pattern-ink)" strokeWidth="1.4" />
      </pattern>
    </defs>
  </svg>
}

function DayDetail({ day }: { day: ActivityDay }) {
  return <>
    <span className="ov-day-detail-head"><strong>{day.fullLabel}</strong> · {day.total} {day.total === 1 ? 'change' : 'changes'}</span>
    <span className="ov-day-detail-rows">
      {ACTIVITY_CATEGORIES.map((category) => <span className="ov-day-detail-row" key={category} data-category={category}>
        <span className={`ov-swatch ov-swatch-${category}`} aria-hidden="true" />
        {CATEGORY_LABELS[category]} <strong>{day.counts[category]}</strong>
      </span>)}
    </span>
  </>
}

export function PolicyChangesChart({ model }: { model: ActivityModel }) {
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [showTable, setShowTable] = useState(false)
  const dayRefs = useRef<Array<HTMLButtonElement | null>>([])
  const stageRef = useRef<HTMLDivElement | null>(null)

  const rows = useMemo(() => model.days.map(toRow), [model.days])
  const tickMap = useMemo(() => new Map(rows.map((row) => [row.key, row.axisLabel])), [rows])
  const tickKeys = useMemo(() => {
    const step = model.rangeDays <= 7 ? 1 : model.rangeDays <= 30 ? 5 : 15
    return rows.filter((_, index) => (rows.length - 1 - index) % step === 0).map((row) => row.key)
  }, [rows, model.rangeDays])
  const activeIndex = activeKey ? model.days.findIndex((day) => day.key === activeKey) : -1
  const activeDay = activeIndex >= 0 ? model.days[activeIndex] : null
  const focusIndex = activeIndex >= 0 ? activeIndex : model.days.length - 1

  const maxTotal = model.days.reduce((max, day) => Math.max(max, day.total), 0)
  const yMax = niceMax(maxTotal)
  const yTicks = [0, yMax / 2, yMax]
  const barSize = model.rangeDays <= 7 ? 28 : model.rangeDays <= 30 ? 10 : 4
  const activeStyle = activeDay ? { '--ov-active-index': activeIndex } as CSSProperties : undefined
  const align = activeIndex <= 0 ? 'start' : activeIndex >= model.days.length - 1 ? 'end' : 'center'

  function moveTo(index: number) {
    const days = model.days
    if (!days.length) return
    const next = Math.min(days.length - 1, Math.max(0, index))
    dayRefs.current[next]?.focus()
    setActiveKey(days[next].key)
  }

  function onDayKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveTo(index - 1)
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      moveTo(index + 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveTo(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      moveTo(model.days.length - 1)
    } else if (event.key === 'Escape') {
      setActiveKey(null)
    }
  }

  if (model.total === 0) {
    return <div className="ov-chart-empty">
      <p className="ov-empty-title">No policy changes in the last {model.rangeDays} days.</p>
      <p className="ov-empty-note">Policies added, removed, saved as draft or scheduled will show up here.</p>
    </div>
  }

  return <>
    <ChartPatternDefs />
    <ul className="ov-legend" aria-label={`Change totals for the last ${model.rangeDays} days`}>
      {ACTIVITY_CATEGORIES.map((category) => <li key={category} data-category={category}>
        <span className={`ov-swatch ov-swatch-${category}`} aria-hidden="true" />
        <span>{CATEGORY_LABELS[category]}</span>
        <strong>{model.totals[category]}</strong>
      </li>)}
    </ul>
    <div className={`ov-chart-plot${model.rangeDays > 30 ? ' is-dense' : model.rangeDays > 7 ? ' is-medium' : ''}`} style={activeStyle}>
      <ChartContainer config={chartConfig} className="ov-chart-canvas">
        <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={model.rangeDays <= 7 ? '32%' : '18%'}>
          <CartesianGrid vertical={false} strokeDasharray="3 4" stroke="var(--border-subtle)" />
          <XAxis
            dataKey="key"
            ticks={tickKeys}
            interval={0}
            tickLine={false}
            axisLine={false}
            height={24}
            tickMargin={4}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            tickFormatter={(key: string) => tickMap.get(key) ?? key}
          />
          <YAxis
            width={30}
            domain={[0, yMax]}
            ticks={yTicks}
            allowDecimals={false}
            axisLine={false}
            tickLine={false}
            tickMargin={4}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
          />
          {ACTIVITY_CATEGORIES.map((category) => <Bar
            key={category}
            dataKey={category}
            stackId="changes"
            fill={`var(--color-${category})`}
            maxBarSize={barSize}
            isAnimationActive={false}
            shape={(props: BarShapeProps) => renderSegment(props, category)}
          />)}
        </BarChart>
      </ChartContainer>
      <div className="ov-chart-stage" ref={stageRef} onMouseLeave={() => { if (!stageRef.current?.contains(document.activeElement)) setActiveKey(null) }} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActiveKey(null) }}>
        <div className="ov-chart-days" role="group" aria-label={`Policy changes per day, last ${model.rangeDays} days. Use the arrow keys to move between days.`}>
          {model.days.map((day, index) => <button
            key={day.key}
            ref={(element) => { dayRefs.current[index] = element }}
            type="button"
            className={`ov-chart-day${activeIndex === index ? ' is-active' : ''}`}
            aria-label={day.accessibleLabel}
            aria-describedby={activeIndex === index ? 'ov-chart-tooltip' : undefined}
            tabIndex={index === focusIndex ? 0 : -1}
            data-day={day.key}
            data-total={day.total}
            data-active={day.counts.active}
            data-draft={day.counts.draft}
            data-scheduled={day.counts.scheduled}
            data-inactive={day.counts.inactive}
            onFocus={() => setActiveKey(day.key)}
            onMouseEnter={() => setActiveKey(day.key)}
            onClick={() => setActiveKey(day.key)}
            onKeyDown={(event) => onDayKeyDown(event, index)}
          />)}
        </div>
        {activeDay && <div id="ov-chart-tooltip" role="tooltip" className={`ov-chart-tooltip is-${align}`} style={{ left: `${((activeIndex + 0.5) / model.days.length) * 100}%` }}>
          <DayDetail day={activeDay} />
        </div>}
      </div>
    </div>
    {activeDay && <div className="ov-chart-day-detail" data-testid="chart-day-detail" aria-hidden="true">
      <DayDetail day={activeDay} />
    </div>}
    <button type="button" className="ov-text-toggle" aria-expanded={showTable} aria-controls="ov-changes-table" onClick={() => setShowTable((open) => !open)}>
      {showTable ? 'Hide table' : 'View as table'}
    </button>
    {showTable && <div className="ov-changes-table-wrap">
      <table id="ov-changes-table" className="ov-changes-table" aria-label={`Policy changes per day for the last ${model.rangeDays} days`}>
        <thead>
          <tr>
            <th scope="col">Day</th>
            {ACTIVITY_CATEGORIES.map((category) => <th scope="col" key={category}>{CATEGORY_LABELS[category]}</th>)}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {model.days.map((day) => <tr key={day.key} data-day={day.key}>
            <th scope="row">{day.fullLabel}</th>
            {ACTIVITY_CATEGORIES.map((category) => <td key={category}>{day.counts[category]}</td>)}
            <td>{day.total}</td>
          </tr>)}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            {ACTIVITY_CATEGORIES.map((category) => <td key={category}>{model.totals[category]}</td>)}
            <td>{model.total}</td>
          </tr>
        </tfoot>
      </table>
    </div>}
  </>
}
