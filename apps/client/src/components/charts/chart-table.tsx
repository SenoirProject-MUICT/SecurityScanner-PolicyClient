import { useTranslation } from 'react-i18next'
import { ChartColumn as ChartIcon, Table2 } from 'lucide-react'
import type { ReactNode } from 'react'

export function ChartTableToggle({ open, onToggle, controls, text, className = 'chart-toggle' }: {
  open: boolean
  onToggle: () => void
  controls?: string
  /** Words only, without the icons. */
  text?: { show: string; hide: string }
  className?: string
}) {
  const { t } = useTranslation('reviews')
  const Icon = open ? ChartIcon : Table2
  return <button type="button" className={className} aria-expanded={open} aria-controls={controls} onClick={onToggle}>
    {!text && <Icon aria-hidden="true" className="size-4" />}
    {open ? text?.hide ?? t('charts.toggle.chart') : text?.show ?? t('charts.toggle.table')}
  </button>
}

export function ChartTable({ id, label, headings, rows, total }: {
  id?: string
  label: string
  headings: string[]
  rows: Array<{ key: string; cells: ReactNode[]; note?: string }>
  total?: ReactNode[]
}) {
  return <div className="chart-table-wrap">
    <table id={id} className="chart-table" aria-label={label}>
      <thead><tr>{headings.map((heading) => <th scope="col" key={heading}>{heading}</th>)}</tr></thead>
      <tbody>
        {rows.map(({ key, cells: [first, ...rest], note }) => <tr key={key} data-row={key}>
          <th scope="row">{first}</th>
          {note ? <td colSpan={headings.length - 1}>{note}</td> : rest.map((cell, index) => <td key={index}>{cell}</td>)}
        </tr>)}
      </tbody>
      {total && <tfoot><tr><th scope="row">{total[0]}</th>{total.slice(1).map((cell, index) => <td key={index}>{cell}</td>)}</tr></tfoot>}
    </table>
  </div>
}
