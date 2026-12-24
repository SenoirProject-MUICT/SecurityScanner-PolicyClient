import { APP_BUILD_LABEL } from '@/libs/updates/version'

/**
 * The end of the "What's new" row. Precedence: New · vX (unread), Update available, the build label.
 * The ● is drawn in CSS and the visible text is hidden from screen readers in favour of a full sentence.
 */
export function WhatsNewStatus({ unread, updateAvailable }: { unread: string | null; updateAvailable: boolean }) {
  if (unread) return <span className="shell-menu-end is-new">
    <span className="sr-only">New release, version {unread}</span>
    <span aria-hidden="true">New · v{unread}</span>
  </span>
  return <span className={`shell-menu-end${updateAvailable ? ' is-warning' : ''}`}>{updateAvailable ? 'Update available' : APP_BUILD_LABEL}</span>
}
