import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, useLocation } from 'react-router'
import { ChevronDown } from 'lucide-react'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { navigationGroups, type NavigationGroup } from '@/constants/navigation'
import { useFeatures } from '@/libs/features/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canAccessTrainingData, canDraftWithAI, canReadAuditLog, canReviewScans } from '@/libs/workspaces/permissions'
import { readChartRange, writeChartRange } from '@/libs/dates'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

const closedSectionsKey = 'zentra-sidebar-closed'

/** Destinations, grouped, with the same collapsible sections and remembered state as before. */
export function SidebarNav({ workspaceId }: { workspaceId: string }) {
  const { state, isMobile } = useSidebar()
  const { pathname, search } = useLocation()
  const overviewPath = withWorkspaceId('/', workspaceId)
  const trendsPath = withWorkspaceId('/scan-trends', workspaceId)
  const dateParams = new URLSearchParams(search)
  const betweenCharts = pathname === overviewPath || pathname === trendsPath
  const dates = betweenCharts && dateParams.has('range')
    ? writeChartRange(readChartRange(dateParams, new Date())).toString()
    : ''
  const { role } = useWorkspaceRole()
  const iconOnly = state === 'collapsed' && !isMobile
  const [closed, setClosed] = useState(readClosedSections)
  // Hide, never disable: Draft with AI writes a policy, so a reviewer's sidebar does not list it.
  const groups = navigationGroups
    .map((group) => ({
      ...group,
      items: group.items.filter(({ to }) =>
        (to !== '/assistant' || canDraftWithAI(role)) &&
        (to !== '/security-reviews' || canReviewScans(role)) &&
        (to !== '/training-data' || canAccessTrainingData(role)) &&
        (to !== '/audit-log' || canReadAuditLog(role))),
    }))
    // A heading with nothing under it would name a place this person does not have.
    .filter((group) => group.items.length)

  function toggleSection(id: string, open: boolean) {
    const next = open ? closed.filter((item) => item !== id) : [...closed, id]
    setClosed(next)
    window.localStorage.setItem(closedSectionsKey, JSON.stringify(next))
  }

  return <>
    {groups.map((group) => <Section key={group.id} group={group} workspaceId={workspaceId} dates={dates} iconOnly={iconOnly} open={iconOnly || !closed.includes(group.id)} onOpenChange={(open) => toggleSection(group.id, open)} />)}
  </>
}

function Section({ group, workspaceId, dates, iconOnly, open, onOpenChange }: { group: NavigationGroup; workspaceId: string; dates: string; iconOnly: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation()
  const { setOpenMobile } = useSidebar()
  const { data: features } = useFeatures()
  const groupLabel = group.labelKey ? t(group.labelKey) : undefined
  const items = <SidebarGroupContent>
    <SidebarMenu aria-label={groupLabel}>
      {group.items.map(({ to, labelKey, end, icon: Icon, flag }) => {
        const label = t(labelKey)
        const target = withWorkspaceId(dates && (to === '/' || to === '/scan-trends') ? `${to}?${dates}` : to, workspaceId)
        const disabledByFlag = Boolean(flag && features && features[flag] === false)
        return <SidebarMenuItem key={to}>
          {disabledByFlag ? (
            <SidebarMenuButton
              tooltip={`${label} (${t('nav.soon')})`}
              className="sidebar-item-soon is-soon"
              render={<span role="link" aria-disabled="true" tabIndex={0} />}
            >
              <Icon aria-hidden="true" strokeWidth={1.75} />
              <span>{label}</span>
              {!iconOnly && <small>{t('nav.soon')}</small>}
            </SidebarMenuButton>
          ) : (
            <SidebarMenuButton tooltip={label} render={<NavLink to={target} end={end} onClick={() => setOpenMobile(false)} />}>
              <Icon aria-hidden="true" strokeWidth={1.75} /><span>{label}</span>
            </SidebarMenuButton>
          )}
        </SidebarMenuItem>
      })}
    </SidebarMenu>
  </SidebarGroupContent>

  if (!group.labelKey) return <SidebarGroup className="app-sidebar-group">{items}</SidebarGroup>
  return <Collapsible open={open} onOpenChange={onOpenChange} render={<SidebarGroup className="app-sidebar-group" />}>
    {!iconOnly && <SidebarGroupLabel render={<CollapsibleTrigger />}>{groupLabel}<ChevronDown aria-hidden="true" /></SidebarGroupLabel>}
    <CollapsibleContent>{items}</CollapsibleContent>
  </Collapsible>
}

function readClosedSections(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(closedSectionsKey) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}
