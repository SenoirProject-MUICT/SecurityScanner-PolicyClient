import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/libs/platform/format'
import { isForbiddenError, usePlatformAudit } from '@/libs/platform/hooks'
import type { AuditArea } from '@/libs/platform/types'
import './admin.css'

export function RecentChanges({ area }: { area: AuditArea }) {
  const { t } = useTranslation('settings')
  const query = usePlatformAudit(area)
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
  const headingId = `adm-changes-${area}`

  // When a 403 arrives, the parent page renders AdminLostAccess instead.
  if (query.isError && isForbiddenError(query.error)) return null

  return <section className="adm-changes" aria-labelledby={headingId}>
    <h3 id={headingId}>{t('admin.recentChanges.title')}</h3>
    {query.isPending ? (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">{t('admin.recentChanges.loading')}</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '80%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '64%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '72%' }} />
      </div>
    ) : query.isError ? (
      <div className="adm-act">
        <p className="adm-muted" role="alert">{t('admin.recentChanges.error')}</p>
        <div className="adm-act-btns">
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t('admin.recentChanges.tryAgain')}</Button>
        </div>
      </div>
    ) : items.length === 0 ? (
      <p className="adm-muted">{t('admin.recentChanges.empty')}</p>
    ) : (
      <>
        <ol className="adm-change-list">
          {items.map((item) => (
            <li key={item.id}>
              <p>
                <strong>{item.actorName}</strong> {item.summary}
                {item.note && <small>{t('admin.recentChanges.note', { note: item.note })}</small>}
              </p>
              <time dateTime={item.at}>{formatDateTime(item.at)}</time>
            </li>
          ))}
        </ol>
        {query.hasNextPage && (
          <div className="adm-change-more">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? t('admin.recentChanges.loadingMore') : t('admin.recentChanges.showMore')}
            </Button>
          </div>
        )}
      </>
    )}
  </section>
}
