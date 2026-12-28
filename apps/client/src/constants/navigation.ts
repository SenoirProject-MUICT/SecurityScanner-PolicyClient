import { ChartColumn, Database, FileText, GitPullRequest, ShieldCheck, LayoutDashboard, ScrollText, Sparkles, Tags, type LucideIcon } from 'lucide-react'
import type { FeatureKey } from '@/libs/platform/types'

export type NavigationItem = { to: string; label: string; end: boolean; icon: LucideIcon; flag?: FeatureKey }
export type NavigationGroup = { id: string; label?: string; items: NavigationItem[] }

/** Sidebar destinations, in the order shown. The route stays /repositories; people know it as "Repository". */
export const navigationGroups: NavigationGroup[] = [
  { id: 'home', items: [{ to: '/', label: 'Overview', end: true, icon: LayoutDashboard }] },
  { id: 'library', label: 'Library', items: [
    { to: '/policies', label: 'Policies', end: false, icon: FileText },
    { to: '/labels', label: 'Labels', end: true, icon: Tags },
    { to: '/assistant', label: 'Draft with AI', end: true, icon: Sparkles, flag: 'draftWithAi' },
  ] },
  { id: 'github', label: 'GitHub', items: [
    { to: '/repositories', label: 'Repository', end: false, icon: GitPullRequest },
    { to: '/security-reviews', label: 'Security reviews', end: false, icon: ShieldCheck },
    { to: '/scan-trends', label: 'Scan trends', end: true, icon: ChartColumn },
    { to: '/training-data', label: 'Training data', end: false, icon: Database },
  ] },
  { id: 'workspace', label: 'Workspace', items: [{ to: '/audit-log', label: 'Audit log', end: true, icon: ScrollText }] },
]
