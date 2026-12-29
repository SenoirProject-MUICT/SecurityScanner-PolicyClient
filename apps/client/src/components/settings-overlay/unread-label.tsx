import { useTranslation } from 'react-i18next'
import { useWhatsNew } from '@/libs/releases/hooks'

/** "New" beside What's new in the nav while a release is unread. */
export function UnreadLabel() {
  const { t } = useTranslation('settings')
  const { unread } = useWhatsNew()
  if (!unread) return null
  return <span className="so-new-label"><span className="sr-only">{t('overlay.unreadNew')}</span><span aria-hidden="true">{t('overlay.new')}</span></span>
}
