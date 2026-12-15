import { Blocks, Bell, ClipboardCheck, Settings2, TriangleAlert, Users, type LucideIcon } from 'lucide-react'

export type SectionId = 'general' | 'members' | 'policy-review' | 'integrations' | 'notifications' | 'danger'

export type SectionDefinition = {
  id: SectionId
  label: string
  icon: LucideIcon
  /** Not built yet: shown in the menu but never opened. */
  soon?: boolean
  /** Anchors inside the section, shown as a submenu while it is open. */
  subsections?: { id: string; label: string }[]
}

export const workspaceGroup: SectionDefinition[] = [
  { id: 'general', label: 'General', icon: Settings2, subsections: [{ id: 'details', label: 'Details' }, { id: 'banner', label: 'Banner' }, { id: 'appearance', label: 'Appearance' }] },
  { id: 'members', label: 'Members', icon: Users, subsections: [{ id: 'people', label: 'People' }, { id: 'join-codes', label: 'Join codes' }] },
  { id: 'policy-review', label: 'Policy review', icon: ClipboardCheck },
  { id: 'integrations', label: 'Integrations', icon: Blocks, soon: true },
  { id: 'notifications', label: 'Notifications', icon: Bell, soon: true },
]

export const administrationGroup: SectionDefinition[] = [
  { id: 'danger', label: 'Danger zone', icon: TriangleAlert },
]

export const sectionTitles: Record<SectionId, { title: string; description: string }> = {
  general: { title: 'General', description: 'Name, banner and how this workspace looks to you.' },
  members: { title: 'Members', description: 'People who can open this workspace and what they can change.' },
  'policy-review': { title: 'Policy review', description: 'Decide whether new and edited policies need an admin’s approval.' },
  integrations: { title: 'Integrations', description: 'Connect the tools your team uses.' },
  notifications: { title: 'Notifications', description: 'Choose how your workspace keeps you informed.' },
  danger: { title: 'Danger zone', description: 'Actions here can’t be undone.' },
}

/** Sections a person can open. Integrations and Notifications are listed but disabled. */
export function isOpenableSection(value: string | null, canAdminister: boolean): value is SectionId {
  if (!value) return false
  if (value === 'danger') return canAdminister
  return ['general', 'members', 'policy-review'].includes(value)
}
