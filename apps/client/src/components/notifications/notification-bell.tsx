import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SheetGrab } from '@/components/shell/sheet-grab'
import type { FooterLayout } from '@/components/shell/shell-footer'
import { badgeLabel } from '@/libs/notifications/format'
import { useFeature } from '@/libs/features/hooks'
import { useDeliverySignal, useUnreadCount } from '@/libs/notifications/hooks'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { NotificationPanel } from './notification-panel'
import './notifications.css'

/** The bell: a popover on desktop; a bottom sheet on the phone (top bar and All workspaces header). */
export function NotificationBell({ layout, workspaceId }: { layout: FooterLayout | 'topbar'; workspaceId?: string }) {
  const { t } = useTranslation('errors')
  const notificationsEnabled = useFeature('notifications')
  const selected = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const target = workspaceId || selected
  const [open, setOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const { data } = useUnreadCount()
  useDeliverySignal()
  if (!notificationsEnabled) return null
  const unread = data?.count ?? 0
  const touch = layout === 'topbar' || layout === 'bar' || layout === 'drawer'
  const name = unread > 0 ? t('notifications.bell.unread', { count: unread }) : t('notifications.bell.label')
  const tooltip = unread > 0 ? t('notifications.tooltip.unread', { count: unread }) : t('notifications.tooltip.label')
  const icon = <>
    <Bell aria-hidden="true" strokeWidth={1.75} />
    {unread > 0 && <span className="ntf-badge" aria-hidden="true">{badgeLabel(unread)}</span>}
  </>

  if (touch) return <>
    <button type="button" className="shell-icon-button ntf-bell" data-touch aria-label={name} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{icon}</button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="shell-menu-sheet ntf-sheet" initialFocus={heading}>
        <SheetHeader className="sr-only"><SheetTitle>{t('notifications.sheet.title')}</SheetTitle><SheetDescription>{t('notifications.sheet.description')}</SheetDescription></SheetHeader>
        <SheetGrab onDismiss={() => setOpen(false)} />
        <NotificationPanel open={open} onClose={() => setOpen(false)} workspaceId={target} density="touch" headingRef={heading} />
      </SheetContent>
    </Sheet>
  </>

  return <Popover open={open} onOpenChange={setOpen}>
    <Tooltip disabled={open}>
      <TooltipTrigger render={<PopoverTrigger className="shell-icon-button ntf-bell" aria-label={name} />}>{icon}</TooltipTrigger>
      <TooltipContent side={layout === 'rail' ? 'right' : 'top'}>{tooltip}</TooltipContent>
    </Tooltip>
    <PopoverContent className="ntf-popover w-[23rem] gap-0 p-0" role="dialog" aria-label={t('notifications.panel.heading')} side="right" align="end" sideOffset={10} initialFocus={heading}>
      <NotificationPanel open={open} onClose={() => setOpen(false)} workspaceId={target} density="compact" headingRef={heading} />
    </PopoverContent>
  </Popover>
}
