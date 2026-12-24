import { useLayoutEffect, useState, type ReactNode } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import './help-loading.css'

/**
 * Keeps what is on screen while a page is fetched, and shows the page's shape only if that takes more
 * than 0.3 seconds.
 */
export function HelpLoading({ loading, children }: { loading: boolean; children?: ReactNode }) {
  // Set only when the wait was long, to the height that keeps the scroll position where it was.
  const [height, setHeight] = useState<number | null>(null)

  // A layout effect, so the wait is counted from the moment the page is marked as loading.
  useLayoutEffect(() => {
    if (!loading) return
    const timer = window.setTimeout(() => setHeight(document.getElementById('help-main')?.offsetHeight ?? 0), 300)
    return () => {
      window.clearTimeout(timer)
      setHeight(null)
    }
  }, [loading])

  if (!loading || height === null) return children
  return <div style={{ minHeight: height }}>
    <div className="help-loading" role="status">
      <span className="sr-only">Loading the page</span>
      <Skeleton className="h-9 w-3/5" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="mt-8 h-6 w-2/5" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  </div>
}

/** A page whose files did not arrive. Reloading also picks up a new version of the app. */
export function HelpPageError() {
  return <StateView
    kind="error"
    headingLevel={1}
    title="This page didn’t load"
    description="Check your connection, then try again."
    action={{ label: 'Try again', onClick: () => window.location.reload() }}
  />
}
