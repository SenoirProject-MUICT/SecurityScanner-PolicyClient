import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { StateNotice } from '@/components/state-view/state-view'
import { Skeleton } from '@/components/ui/skeleton'

export type ChartError = { message: string; onRetry: () => void }
export type LittleData = { below: number; note: string; content: ReactNode }

export type ChartStateProps = {
  /** The first load only: it replaces the chart with a placeholder. */
  loading?: boolean
  error?: ChartError
  /** One plain sentence (or a node) for no data. */
  empty?: ReactNode
}

/** Loading, error and no-data for every chart. Data already on screen stays there when a refresh fails. */
export function ChartState({ label, loading, error, empty, hasData, skeleton, children }: ChartStateProps & {
  label: string
  hasData: boolean
  skeleton: 'columns' | 'rows'
  children: ReactNode
}) {
  const { t } = useTranslation('reviews')
  if (loading) {
    return <div role="status" className={`chart-skeleton is-${skeleton}`}>
      <span className="sr-only">{t('charts.loadingChart', { label: label.toLowerCase() })}</span>
      {Array.from({ length: skeleton === 'rows' ? 4 : 12 }, (_, index) => <Skeleton key={index} className="motion-reduce:animate-none" />)}
    </div>
  }
  return <>
    {error && <StateNotice kind="error" message={error.message} action={{ label: t('repositories.tryAgain'), onClick: error.onRetry }} />}
    {hasData ? children : !error && (typeof empty === 'string' ? <p className="chart-note">{empty}</p> : empty)}
  </>
}
