import { useTranslation } from 'react-i18next'
import { useId, type CSSProperties, type ReactNode } from 'react'
import { cn } from '@/libs/utils'
import { ChartState, type ChartStateProps, type LittleData } from './chart-state'
import { ChartTable, ChartTableToggle } from './chart-table'
import { useTableView } from './use-table-view'
import { formatCount, widthFor } from './format'
import './charts.css'

export type BarRow = {
  key: string
  name: string
  value: number
  tone: string
  href?: string
  /** The value of the period before, drawn as a mark. Needs `beforeLabel`. */
  before?: number
  /** Shown after the bar instead of the number, such as "4 days". Give `valueText` for the table. */
  end?: ReactNode
  valueText?: string
}

export type BarRowsProps = ChartStateProps & {
  label: string
  headings: [string, string]
  rows: BarRow[]
  /** The value a full bar stands for. The largest row when not set. */
  max?: number
  /** Turns on the "before" marks, the change and the number column. */
  beforeLabel?: string
  little?: LittleData
  table?: boolean
  onTableChange?: (table: boolean) => void
  hideToggle?: boolean
  selection?: { key: string | null; onSelect: (key: string) => void }
  hideBeforeLabel?: boolean
  footer?: ReactNode
}

/** One row per thing: name, bar, number. */
export function BarRows({ label, headings, rows, max, beforeLabel, little, loading, error, empty, table, onTableChange, hideToggle, selection, hideBeforeLabel, footer }: BarRowsProps) {
  const { t } = useTranslation('reviews')
  const id = useId()
  const [showTable, toggleTable] = useTableView(table, onTableChange)
  const top = max ?? rows.reduce((most, row) => Math.max(most, row.value, row.before ?? 0), 1)
  const share = (value: number) => Math.min(1, value / top)
  const total = rows.reduce((all, row) => all + row.value, 0)
  const before = Boolean(beforeLabel)
  // Every row keeps the same room for its number and change, so a full bar is the same length in all of them.
  const room = {
    '--chart-value': widthFor(rows.map((row) => row.end ? row.valueText ?? '' : formatCount(row.value))),
    // A note such as "4 days" brings an icon with it.
    '--chart-icon': rows.some((row) => row.end) ? '22px' : '0px',
    '--chart-change': widthFor(rows.map((row) => `↑${formatCount(Math.abs(row.value - (row.before ?? row.value)))}`)),
  } as CSSProperties

  return <div className="chart">
    <ChartState label={label} loading={loading} error={error} empty={empty} hasData={rows.length > 0} skeleton="rows">
      {little && total > 0 && total < little.below ? <>
        {little.content}
        <p className="chart-note">{little.note}</p>
      </> : <>
        {before && !hideBeforeLabel && <p className="chart-before-key"><span className="chart-mark" aria-hidden="true" />{beforeLabel}</p>}
        {showTable ? <ChartTable
          id={`${id}-table`}
          label={label}
          headings={[...headings, ...(beforeLabel ? [beforeLabel] : [])]}
          rows={rows.map((row) => ({ key: row.key, cells: [row.name, row.valueText ?? formatCount(row.value), ...(before ? [formatCount(row.before ?? 0)] : [])] }))}
        /> : <ul className={cn('chart-rows', before && 'has-before')} style={room} aria-label={label}>
          {rows.map((row) => {
            const change = row.value - (row.before ?? row.value)
            const content = <>
              {row.href && !selection ? <a className="chart-row-name" href={row.href}>{row.name}</a> : <span className="chart-row-name">{row.name}</span>}{' '}
              <span className="chart-track">
                <span className="chart-bar-area" aria-hidden="true">
                  {row.value > 0 && <span className={`chart-bar chart-fill-${row.tone}`} style={{ '--share': share(row.value) } as CSSProperties} />}
                  {before && row.before !== undefined && <span className="chart-mark" style={{ left: `${share(row.before) * 100}%` }} />}
                </span>
                <span className={cn('chart-row-value', Boolean(row.end) && 'is-end')}>{row.end ?? formatCount(row.value)}</span>
              </span>
              {before && <span className="chart-change">
                {change !== 0 && <>
                  <span aria-hidden="true">{change > 0 ? '↑' : '↓'}{formatCount(Math.abs(change))}</span>
                  <span className="sr-only"> {t(change > 0 ? 'charts.moreThanBefore' : 'charts.fewerThanBefore', { count: formatCount(Math.abs(change)) })}</span>
                </>}
              </span>}
            </>
            return <li key={row.key} data-row={row.key}>
              {selection ? <button type="button" className="chart-row-select" aria-pressed={selection.key === row.key}
                onClick={() => selection.onSelect(row.key)}>{content}</button> : content}
            </li>
          })}
        </ul>}
        {!hideToggle && <ChartTableToggle open={showTable} onToggle={toggleTable} controls={showTable ? `${id}-table` : undefined} />}
        {footer}
      </>}
    </ChartState>
  </div>
}
