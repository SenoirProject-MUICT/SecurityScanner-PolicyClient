import { useWhatsNew } from '@/libs/releases/hooks'

/** "New" beside What's new in the nav while a release is unread. */
export function UnreadLabel() {
  const { unread } = useWhatsNew()
  if (!unread) return null
  return <span className="so-new-label"><span className="sr-only">New release</span><span aria-hidden="true">New</span></span>
}
