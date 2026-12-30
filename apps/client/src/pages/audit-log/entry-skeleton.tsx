import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import './audit-log.css'

const DAYS = [[52, 70, 46, 66, 76], [59, 50, 68, 57]]

/** The outline of the days and rows that are coming. */
export function EntrySkeleton({ active, fallback }: { active: boolean; fallback?: ReactNode }) {
  const { t } = useTranslation('settings')
  return <LoadingStatus active={active} fallback={fallback} label={t('auditLog.page.skeletonLoading')} className="audit-days">
    {DAYS.map((widths, day) => <div key={day} className="audit-day">
      <div className="audit-day-skeleton"><Skeleton className="h-3 w-14" /><Skeleton className="h-3 w-20" /></div>
      <div>{widths.map((width) => <div key={width} className="audit-row audit-row-skeleton">
        <Skeleton className="audit-time h-3 w-9" />
        <Skeleton className="audit-mark" />
        <Skeleton className="audit-sentence h-3" style={{ width: `${width}%` }} />
        <Skeleton className="audit-kind h-3 w-16" />
      </div>)}</div>
    </div>)}
  </LoadingStatus>
}
