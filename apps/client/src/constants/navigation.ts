import { ChartColumn, Database, FileText, GitPullRequest, ShieldCheck, LayoutDashboard, ScrollText, Sparkles, Tags, type LucideIcon } from 'lucide-react'
import type { FeatureKey } from '@/libs/platform/types'

export type NavigationKey =
  | 'nav.overview'
  | 'nav.policies'
  | 'nav.labels'
  | 'nav.draftWithAi'
  | 'nav.repository'
  | 'nav.securityReviews'
  | 'nav.scanTrends'
  | 'nav.trainingData'
  | 'nav.auditLog'
export type NavigationGroupKey = 'nav.groups.library' | 'nav.groups.github' | 'nav.groups.workspace'
export type NavigationItem = { to: string; labelKey: NavigationKey; end: boolean; icon: LucideIcon; flag?: FeatureKey }
export type NavigationGroup = { id: string; labelKey?: NavigationGroupKey; items: NavigationItem[] }

/** Sidebar destinations, in the order shown. The route stays /repositories; people know it as "Repository". */
export const navigationGroups: NavigationGroup[] = [
  { id: 'home', items: [{ to: '/', labelKey: 'nav.overview', end: true, icon: LayoutDashboard }] },
  { id: 'library', labelKey: 'nav.groups.library', items: [
    { to: '/policies', labelKey: 'nav.policies', end: false, icon: FileText },
    { to: '/labels', labelKey: 'nav.labels', end: true, icon: Tags },
    { to: '/assistant', labelKey: 'nav.draftWithAi', end: true, icon: Sparkles, flag: 'draftWithAi' },
  ] },
  { id: 'github', labelKey: 'nav.groups.github', items: [
    { to: '/repositories', labelKey: 'nav.repository', end: false, icon: GitPullRequest },
    { to: '/security-reviews', labelKey: 'nav.securityReviews', end: false, icon: ShieldCheck },
    { to: '/scan-trends', labelKey: 'nav.scanTrends', end: true, icon: ChartColumn },
    { to: '/training-data', labelKey: 'nav.trainingData', end: false, icon: Database },
  ] },
  { id: 'workspace', labelKey: 'nav.groups.workspace', items: [{ to: '/audit-log', labelKey: 'nav.auditLog', end: true, icon: ScrollText }] },
]
