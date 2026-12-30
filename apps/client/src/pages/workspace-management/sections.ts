import type { TFunction } from 'i18next'
import { Blocks, Bell, ClipboardCheck, Database, Megaphone, Settings2, ShieldCheck, TriangleAlert, Users, type LucideIcon } from 'lucide-react'

export type SectionId = 'general' | 'members' | 'security' | 'policy-review' | 'integrations' | 'notifications' | 'announcements' | 'training-data' | 'danger'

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
  { id: 'members', label: 'Members', icon: Users, subsections: [{ id: 'people', label: 'People' }, { id: 'invitations', label: 'Invitations' }, { id: 'join-codes', label: 'Join codes' }] },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'policy-review', label: 'Approvals', icon: ClipboardCheck, subsections: [{ id: 'policy-approvals', label: 'Policies' }, { id: 'pull-request-approvals', label: 'Pull requests' }] },
  { id: 'integrations', label: 'Integrations', icon: Blocks },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'announcements', label: 'Announcements', icon: Megaphone },
  { id: 'training-data', label: 'Training data', icon: Database },
]

export const administrationGroup: SectionDefinition[] = [
  { id: 'danger', label: 'Danger zone', icon: TriangleAlert },
]

export const sectionTitles: Record<SectionId, { title: string; description: string }> = {
  general: { title: 'General', description: 'Name, banner and how this workspace looks to you.' },
  members: { title: 'Members', description: 'People who can open this workspace and what they can change.' },
  security: { title: 'Security', description: 'Two-step sign-in policy for this workspace.' },
  'policy-review': { title: 'Approvals', description: 'Decide what needs a second person’s approval.' },
  integrations: { title: 'Integrations', description: 'Connect the tools your team uses.' },
  notifications: { title: 'Notifications', description: 'Choose how your workspace keeps you informed.' },
  announcements: { title: 'Announcements', description: 'Tell everyone in this workspace something.' },
  'training-data': { title: 'Training data', description: 'Manage how long the workspace keeps file text collected from security reviews.' },
  danger: { title: 'Danger zone', description: 'Actions here can’t be undone.' },
}

/** Sections a person can open. */
export function isOpenableSection(value: string | null, canAdminister: boolean): value is SectionId {
  if (!value) return false
  if (value === 'training-data') return true
  if (value === 'danger' || value === 'announcements' || value === 'security') return canAdminister
  return ['general', 'members', 'policy-review', 'integrations', 'notifications'].includes(value)
}

const asText = (t: TFunction<'settings'>) => t as unknown as (key: string) => string

export const sectionLabelText = (id: SectionId, t: TFunction<'settings'>) => asText(t)(`workspace.sectionsLabel.${id}`)
export const sectionTitleText = (id: SectionId, t: TFunction<'settings'>) => asText(t)(`workspace.title.${id}`)
export const sectionDescriptionText = (id: SectionId, t: TFunction<'settings'>) => asText(t)(`workspace.description.${id}`)
export const subsectionLabelText = (id: string, t: TFunction<'settings'>) => asText(t)(`workspace.sub.${id}`)
