import { formatCount } from './format'

export type LegendItem = { key: string; label: string; tone: string; value?: number; previous?: number | null }

function Change({ value, previous }: { value: number; previous: number }) {
  const change = value - previous
  if (change === 0) return null
  return <span className="chart-change">
    <span aria-hidden="true">{change > 0 ? '↑' : '↓'}{formatCount(Math.abs(change))}</span>
    <span className="sr-only"> {formatCount(Math.abs(change))} {change > 0 ? 'more' : 'fewer'} than before</span>
  </span>
}

export function ChartLegend({ label, items }: { label: string; items: LegendItem[] }) {
  return <ul className="chart-legend" aria-label={label}>
    {items.map((item) => <li key={item.key} data-category={item.key}>
      <span className={`chart-swatch chart-fill-${item.tone}`} aria-hidden="true" />
      <span>{item.label}</span>
      {item.value !== undefined && <>{' '}<strong>{formatCount(item.value)}</strong></>}
      {item.value !== undefined && item.previous != null && <Change value={item.value} previous={item.previous} />}
    </li>)}
  </ul>
}
