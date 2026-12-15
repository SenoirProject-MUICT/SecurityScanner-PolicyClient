import { Fragment } from 'react'
import { NavLink } from 'react-router'
import { BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Skeleton } from '@/components/ui/skeleton'
import type { BreadcrumbSegment } from '@/stores/breadcrumb-store'

/** The segments after the workspace; the last one is the current page. */
export function BreadcrumbTrailItems({ trail }: { trail: BreadcrumbSegment[] }) {
  return <>{trail.map((segment, index) => {
    const isLast = index === trail.length - 1
    return <Fragment key={`${index}-${segment.label}`}>
      <BreadcrumbSeparator />
      <BreadcrumbItem className="min-w-0">
        {segment.pending
          ? <><Skeleton aria-hidden="true" className="h-3 w-24" /><span role="status" className="sr-only">Loading</span></>
          : isLast || !segment.to
            ? <BreadcrumbPage title={segment.label} className="block max-w-[26ch] truncate sm:max-w-[min(26ch,40vw)]">{segment.label}</BreadcrumbPage>
            : <BreadcrumbLink title={segment.label} className="block max-w-[240px] truncate" render={<NavLink to={segment.to} />}>{segment.label}</BreadcrumbLink>}
      </BreadcrumbItem>
    </Fragment>
  })}</>
}
