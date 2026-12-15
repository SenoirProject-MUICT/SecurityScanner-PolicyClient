import { FileText, GitPullRequest, LayoutDashboard, Settings, Sparkles, Tags, UsersRound, type LucideIcon } from 'lucide-react'

export type NavigationItem = { to: string; label: string; end: boolean; icon: LucideIcon }
export type NavigationGroup = { id: string; label?: string; items: NavigationItem[] }

/** Sidebar destinations, in the order shown. The route stays /repositories; people know it as "Code review". */
export const navigationGroups: NavigationGroup[] = [
  { id: 'home', items: [{ to: '/', label: 'Overview', end: true, icon: LayoutDashboard }] },
  { id: 'library', label: 'Library', items: [
    { to: '/policies', label: 'Policies', end: false, icon: FileText },
    { to: '/labels', label: 'Labels', end: true, icon: Tags },
    { to: '/assistant', label: 'Draft with AI', end: true, icon: Sparkles },
  ] },
  { id: 'github', label: 'GitHub', items: [{ to: '/repositories', label: 'Code review', end: false, icon: GitPullRequest }] },
  { id: 'workspace', label: 'Workspace', items: [
    { to: '/workspace-management?section=members', label: 'Members', end: true, icon: UsersRound },
    { to: '/workspace-management', label: 'Settings', end: false, icon: Settings },
  ] },
]
