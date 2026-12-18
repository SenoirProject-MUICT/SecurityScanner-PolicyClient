import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/libs/platform/format'
import { isForbiddenError, usePlatformAudit } from '@/libs/platform/hooks'
import type { AuditArea } from '@/libs/platform/types'
import './admin.css'

export function RecentChanges({ area }: { area: AuditArea }) {
  const query = usePlatformAudit(area)
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
  const headingId = `adm-changes-${area}`

  // When a 403 arrives, the parent page renders AdminLostAccess instead.
  if (query.isError && isForbiddenError(query.error)) return null

  return <section className="adm-changes" aria-labelledby={headingId}>
    <h3 id={headingId}>Recent changes</h3>
    {query.isPending ? (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">Loading recent changes</span>
        <Skeleton className="adm-skeleton-bar" style={{ width: '80%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '64%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '72%' }} />
      </div>
    ) : query.isError ? (
      <div className="adm-act">
        <p className="adm-muted" role="alert">Couldn’t load recent changes.</p>
        <div className="adm-act-btns">
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>
        </div>
      </div>
    ) : items.length === 0 ? (
      <p className="adm-muted">No changes yet.</p>
    ) : (
      <>
        <ol className="adm-change-list">
          {items.map((item) => (
            <li key={item.id}>
              <p>
                <strong>{item.actorName}</strong> {item.summary}
                {item.note && <small>Note: “{item.note}”</small>}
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
              {query.isFetchingNextPage ? 'Loading…' : 'Show more'}
            </Button>
          </div>
        )}
      </>
    )}
  </section>
}
