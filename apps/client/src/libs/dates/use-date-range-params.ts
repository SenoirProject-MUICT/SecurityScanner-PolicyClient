import { useCallback } from 'react'
import { useSearchParams } from 'react-router'
import {
  readChartRange,
  resolveChartRange,
  writeChartRange,
  type ChartRangeSelection,
  type ResolvedChartRange,
} from './index'
import { useLocalNow } from './use-local-today'

export function useDateRangeParams(options: { minDay?: string; now?: Date } = {}): {
  selection: ChartRangeSelection
  resolved: ResolvedChartRange
  now: Date
  setSelection: (next: ChartRangeSelection, navigateOptions?: { replace?: boolean }) => void
} {
  const now = useLocalNow(options.now)
  const [params, setParams] = useSearchParams()
  const selection = readChartRange(params, now)
  const resolved = resolveChartRange(selection, now, options.minDay)

  const setSelection = useCallback(
    (next: ChartRangeSelection, navigateOptions?: { replace?: boolean }) => {
      setParams((current) => writeChartRange(next, current), navigateOptions)
    },
    [setParams],
  )

  return { selection, resolved, now, setSelection }
}
