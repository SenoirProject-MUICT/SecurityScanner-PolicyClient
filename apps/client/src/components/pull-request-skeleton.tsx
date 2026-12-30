import { useTranslation } from 'react-i18next'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { CHECKS_MIN_HEIGHT } from '@/libs/repositories/layout'
import { cn } from '@/libs/utils'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'

/** Placeholder boxes sized like the loaded page, so nothing moves when the data arrives. */
const bar = 'bg-[var(--surface-hover,var(--muted))]'

export function MergeBarSkeleton() {
  return <div aria-busy="true" className="flex flex-col gap-3 max-lg:min-h-[8.75rem]">
    <div className="flex gap-2.5"><Skeleton className={cn('size-5 rounded-full', bar)} /><div className="flex flex-col gap-2"><Skeleton className={cn('h-5 w-40', bar)} /><Skeleton className={cn('h-4 w-52', bar)} /></div></div>
    <div className="flex gap-2 pl-[1.875rem]"><Skeleton className={cn('h-8 w-24 max-sm:h-11', bar)} /><Skeleton className={cn('h-8 w-36 max-sm:h-11', bar)} /></div>
  </div>
}

export function ChecksSkeleton() {
  useTranslation('reviews')
  const checksLabel = usePreferencesStore((state) => state.checksLabel)
  return <section aria-busy="true" className={cn('mb-10 flex flex-col gap-4', CHECKS_MIN_HEIGHT)}>
    <div aria-hidden="true" className="text-lg font-medium">{checksNoun(checksLabel)}</div>
    <div className="overflow-hidden rounded-[var(--radius-surface,0.75rem)] border bg-[var(--surface-subtle)]/60 p-5">
      <div className="flex w-full gap-14 overflow-hidden">
        {[3, 2, 2].map((nodes, stage) => <div key={stage} className="flex min-w-[196px] flex-1 basis-0 flex-col gap-2.5 max-md:first:min-w-full max-md:[&:not(:first-child)]:hidden">
          <Skeleton className={cn('mb-0.5 h-6 w-2/5', bar)} />
          {Array.from({ length: nodes }, (_, index) => <Skeleton key={index} className={cn('h-11 w-full rounded-full border border-dashed', bar)} />)}
        </div>)}
      </div>
    </div>
  </section>
}

export function FilesSkeleton({ count }: { count: number }) {
  const { t } = useTranslation('reviews')
  return <section aria-busy="true" className="flex flex-col gap-4">
    <div aria-hidden="true" className="text-lg font-medium">{t('changedFiles.title')}</div>
    <div className="flex flex-col gap-3">{Array.from({ length: Math.min(Math.max(count, 1), 5) }, (_, index) => <Skeleton key={index} className={cn('h-12 w-full sm:h-11', bar)} />)}</div>
  </section>
}

/** The whole page, for a pull request opened by its address, before anything is known. */
export function PullRequestSkeleton({ visible }: { visible: boolean }) {
  const { t } = useTranslation('reviews')
  return <div>
    <LoadingStatus visible={visible} label={t('pullRequests.loading')}>
      <div className="mb-8 flex flex-col gap-3">
        <Skeleton className={cn('h-7 w-3/5', bar)} />
        <Skeleton className={cn('h-5 w-1/2', bar)} />
      </div>
      <MergeBarSkeleton />
      <div className="mb-6 flex h-11 items-center gap-4 border-b sm:h-9">
        <Skeleton className={cn('h-4 w-14', bar)} />
        <Skeleton className={cn('h-4 w-16', bar)} />
        <Skeleton className={cn('h-4 w-20', bar)} />
      </div>
      <div className="mb-10 flex flex-col gap-2"><Skeleton className={cn('h-4 w-full max-w-[72ch]', bar)} /><Skeleton className={cn('h-4 w-[92%] max-w-[66ch]', bar)} /><Skeleton className={cn('h-4 w-[64%] max-w-[46ch]', bar)} /></div>
    </LoadingStatus>
  </div>
}
