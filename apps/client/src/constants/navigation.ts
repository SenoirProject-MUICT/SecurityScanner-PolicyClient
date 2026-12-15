import { FileText, GitPullRequest, LayoutDashboard, Sparkles, Tags, type LucideIcon } from 'lucide-react'

export type NavigationItem = { to: string; label: string; end: boolean; icon: LucideIcon }
export type NavigationGroup = { id: string; label?: string; items: NavigationItem[] }

/** Sidebar destinations, in the order shown. Workspace settings (with Members) opens from the workspace menu, Account and App settings from the profile menu. The route stays /repositories; people know it as "Code review". */
export const navigationGroups: NavigationGroup[] = [
  { id: 'home', items: [{ to: '/', label: 'Overview', end: true, icon: LayoutDashboard }] },
  { id: 'library', label: 'Library', items: [
    { to: '/policies', label: 'Policies', end: false, icon: FileText },
    { to: '/labels', label: 'Labels', end: true, icon: Tags },
    { to: '/assistant', label: 'Draft with AI', end: true, icon: Sparkles },
  ] },
  { id: 'github', label: 'GitHub', items: [{ to: '/repositories', label: 'Code review', end: false, icon: GitPullRequest }] },
]
