import { useTranslation } from 'react-i18next'
import { useId, type CSSProperties, type ReactNode } from 'react'
import { StatusLabel, type StatusKind } from '@/components/status-label'
import { cn } from '@/libs/utils'
import { ChartLegend } from './chart-legend'
import { ChartState, type ChartStateProps } from './chart-state'
import { ChartTable, ChartTableToggle } from './chart-table'
import { useTableView } from './use-table-view'
import { formatCount, widthFor } from './format'
import './charts.css'

type Part = { key: string; label: string; tone: string }

type TableProps = {
  table?: boolean
  onTableChange?: (table: boolean) => void
  hideToggle?: boolean
  footer?: ReactNode
}

/** The coloured pieces. Its name says every value, so colour is never the only sign. */
function Bar({ name, parts, values, share }: { name: string; parts: Part[]; values: Record<string, number>; share?: number }) {
  const said = parts.map((part) => `${part.label} ${formatCount(values[part.key] ?? 0)}`).join(', ')
  return <span className="chart-split" role="img" aria-label={`${name}: ${said}`} title={said} style={{ '--share': share } as CSSProperties}>
    {parts.filter((part) => (values[part.key] ?? 0) > 0).map((part) => <span key={part.key} className={`chart-split-part chart-fill-${part.tone}`} style={{ flexGrow: values[part.key] }} />)}
  </span>
}

export type SplitBarProps = ChartStateProps & TableProps & {
  label: string
  nameHeading: string
  valueHeading: string
  parts: Array<Part & { value: number; status: StatusKind }>
}

/** One full bar with a list under it: an icon, a word and a number for each part. */
export function SplitBar({ label, nameHeading, valueHeading, parts, loading, error, empty, table, onTableChange, hideToggle, footer }: SplitBarProps) {
  const id = useId()
  const [showTable, toggleTable] = useTableView(table, onTableChange)
  return <div className="chart">
    <ChartState label={label} loading={loading} error={error} empty={empty} hasData={parts.some((part) => part.value > 0)} skeleton="rows">
      {showTable
        ? <ChartTable id={`${id}-table`} label={label} headings={[nameHeading, valueHeading]} rows={parts.map((part) => ({ key: part.key, cells: [part.label, formatCount(part.value)] }))} />
        : <>
          <Bar name={label} parts={parts} values={Object.fromEntries(parts.map((part) => [part.key, part.value]))} />
          <ul className="chart-parts" aria-label={label}>
            {parts.map((part) => <li key={part.key} className={cn(part.value === 0 && 'is-zero')}>
              {/* The icon carries the colour; the word stays in ink, as in the design. */}
              <StatusLabel kind={part.status} className={part.value === 0 ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'}>{part.label}</StatusLabel>{' '}
              <strong>{formatCount(part.value)}</strong>
            </li>)}
          </ul>
        </>}
      {!hideToggle && <ChartTableToggle open={showTable} onToggle={toggleTable} controls={showTable ? `${id}-table` : undefined} />}
      {footer}
    </ChartState>
  </div>
}

export type SplitRow = {
  key: string
  name: string
  href?: string
  status?: ReactNode
  /** `null` when there is nothing to count; `emptyText` says why. */
  values: Record<string, number> | null
  emptyText?: string
}

export type SplitRowsProps = ChartStateProps & TableProps & {
  label: string
  nameHeading: string
  series: Part[]
  rows: SplitRow[]
  /** Words before the legend. */
  lead?: string
  legendCounts?: boolean
}

/** A legend, then one segmented bar per row, all on the same scale. */
export function SplitRows({ label, nameHeading, series, rows, lead, legendCounts = true, loading, error, empty, table, onTableChange, hideToggle, footer }: SplitRowsProps) {
  const { t } = useTranslation('reviews')
  const id = useId()
  const [showTable, toggleTable] = useTableView(table, onTableChange)
  const sum = (values: Record<string, number> | null) => series.reduce((total, part) => total + (values?.[part.key] ?? 0), 0)
  const top = rows.reduce((most, row) => Math.max(most, sum(row.values)), 1)
  const totals = series.map((part) => rows.reduce((total, row) => total + (row.values?.[part.key] ?? 0), 0))

  return <div className="chart">
    <ChartState label={label} loading={loading} error={error} empty={empty} hasData={rows.length > 0} skeleton="rows">
      <div className="chart-lead">
        {lead && <span>{lead}</span>}
        <ChartLegend label={t('charts.totals', { label })} items={series.map((part, index) => ({ ...part, value: legendCounts ? totals[index] : undefined }))} />
      </div>
      {showTable ? <ChartTable
        id={`${id}-table`}
        label={label}
        headings={[nameHeading, ...series.map((part) => part.label), t('charts.total')]}
        rows={rows.map((row) => ({
          key: row.key,
          cells: [row.name, ...series.map((part) => formatCount(row.values?.[part.key] ?? 0)), formatCount(sum(row.values))],
          note: row.values ? undefined : row.emptyText,
        }))}
      /> : <ul className="chart-split-rows" style={{ '--chart-value': widthFor(rows.map((row) => formatCount(sum(row.values)))) } as CSSProperties} aria-label={label}>
        {rows.map((row) => {
          const total = sum(row.values)
          return <li key={row.key} data-row={row.key} className={cn(row.status !== undefined && 'has-status')}>
            {row.href ? <a className="chart-row-name" href={row.href}>{row.name}</a> : <span className="chart-row-name">{row.name}</span>}{' '}
            {row.status !== undefined && <span className="chart-row-status">{row.status}</span>}{' '}
            <span className="chart-track">
              {row.values === null ? <span className="chart-note">{row.emptyText}</span> : <>
                {total > 0 && <Bar name={row.name} parts={series} values={row.values} share={total / top} />}
                <span className="chart-row-value">{formatCount(total)}</span>
              </>}
            </span>
          </li>
        })}
      </ul>}
      {!hideToggle && <ChartTableToggle open={showTable} onToggle={toggleTable} controls={showTable ? `${id}-table` : undefined} />}
      {footer}
    </ChartState>
  </div>
}
