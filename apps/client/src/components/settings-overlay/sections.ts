import { lazy, type ComponentType, type LazyExoticComponent, type SVGProps } from 'react'
import type { TFunction } from 'i18next'
import i18n from '@/libs/i18n'
import { ArrowDownToLine, Bell, Gauge, History, Info, KeyRound, LockKeyhole, Mail, Megaphone, Server, ShieldCheck, SlidersHorizontal, ToggleRight, Trash2, UserRound, Wrench } from 'lucide-react'
import { GithubIcon } from '@/components/github-icon'

export type SectionId =
  | 'account'
  | 'security'
  | 'deleted-workspaces'
  | 'appearance'
  | 'notifications'
  | 'whats-new'
  | 'about'
  | 'ownership-offer'
  | 'admin-update'
  | 'admin-github'
  | 'admin-email'
  | 'admin-server'
  | 'admin-limits'
  | 'admin-flags'
  | 'admin-password-resets'
  | 'admin-account-recovery'
  | 'admin-announcements'
  | 'admin-maintenance'
  | 'admin-owner'

export type SectionGroup = 'You' | 'Zentra' | 'Administration'
export type SectionVisibility = 'always' | 'platform-owner' | 'ownership-offer'

export type SettingsRowEntry = { rowId: string; label: string; keywords: string[] }

export type SectionDef = {
  id: SectionId
  label: string
  description: string
  group: SectionGroup
  Icon: ComponentType<SVGProps<SVGSVGElement> & { strokeWidth?: number | string }>
  visibility?: SectionVisibility
  /** What a person might type to find it. */
  keywords: string[]
  rows: SettingsRowEntry[]
  Component: LazyExoticComponent<ComponentType>
}

export const SECTIONS: SectionDef[] = [
  {
    id: 'account', label: 'Account', group: 'You', Icon: UserRound,
    description: 'Your profile and how you sign in. Changes apply in every workspace.',
    keywords: ['profile', 'sign in'],
    rows: [
      { rowId: 'photo', label: 'Profile picture', keywords: ['avatar', 'picture', 'image', 'photo'] },
      { rowId: 'name', label: 'Name', keywords: ['display name'] },
      { rowId: 'email', label: 'Email', keywords: ['address'] },
      { rowId: 'password', label: 'Password', keywords: ['sign-in', 'sign in', 'security'] },
      { rowId: 'devices', label: 'Where you’re signed in', keywords: ['sign out', 'log out', 'logout', 'session', 'devices'] },
    ],
    Component: lazy(() => import('./sections/account-section')),
  },
  {
    id: 'security', label: 'Security', group: 'You', Icon: ShieldCheck,
    description: 'Protect your account with an authenticator app and backup codes.',
    keywords: ['two-step', '2fa', 'mfa', 'totp', 'authenticator', 'backup codes', 'recovery'],
    rows: [
      { rowId: 'two-step', label: 'Two-step sign-in', keywords: ['2fa', 'mfa', 'totp', 'authenticator'] },
      { rowId: 'backup-codes', label: 'Backup codes', keywords: ['recovery', 'codes'] },
    ],
    Component: lazy(() => import('./sections/security-section')),
  },
  {
    id: 'deleted-workspaces', label: 'Deleted workspaces', group: 'You', Icon: Trash2,
    description: 'Only workspaces you own appear here. Each is kept for 30 days. Times are in Bangkok.',
    keywords: ['deleted', 'trash', 'restore', 'recover', 'workspace'],
    rows: [],
    Component: lazy(() => import('./sections/deleted-workspaces-section')),
  },
  {
    id: 'appearance', label: 'Appearance', group: 'You', Icon: SlidersHorizontal,
    description: 'How Zentra looks and what it calls things. Saved to your account.',
    keywords: ['theme', 'display'],
    rows: [
      { rowId: 'theme', label: 'Theme', keywords: ['dark', 'light', 'system', 'colour', 'color'] },
      { rowId: 'checks-label', label: 'Name for pull request checks', keywords: ['pipeline', 'checks', 'naming'] },
    ],
    Component: lazy(() => import('./sections/appearance-section')),
  },
  {
    id: 'notifications', label: 'Notifications', group: 'You', Icon: Bell,
    description: 'What Zentra tells you about.',
    keywords: ['alerts', 'email'],
    rows: [
      { rowId: 'app', label: 'App notifications', keywords: ['updates', 'maintenance', 'releases'] },
      { rowId: 'workspace', label: 'Workspace notifications', keywords: ['invitations', 'roles', 'members'] },
      { rowId: 'account', label: 'Account & security', keywords: ['security', 'locked', 'always on'] },
    ],
    Component: lazy(() => import('./sections/notifications-section')),
  },
  {
    id: 'whats-new', label: 'What’s new', group: 'Zentra', Icon: History,
    description: 'Release notes for the versions installed here.',
    keywords: ['release', 'changelog', 'updates', 'version'],
    rows: [],
    Component: lazy(() => import('./sections/whats-new-section')),
  },
  {
    id: 'about', label: 'About', group: 'Zentra', Icon: Info,
    description: 'The version of Zentra you are using and the server it talks to.',
    keywords: ['version', 'build'],
    rows: [
      { rowId: 'version', label: 'Version', keywords: ['build', 'release'] },
      { rowId: 'server', label: 'Server status', keywords: ['connection', 'api', 'health'] },
      { rowId: 'release-notes', label: 'Release notes', keywords: ['changelog', 'history'] },
    ],
    Component: lazy(() => import('./sections/about-section')),
  },
  {
    id: 'ownership-offer', label: 'Platform owner', group: 'Zentra', Icon: KeyRound,
    visibility: 'ownership-offer',
    description: 'Review a pending request to take over platform ownership.',
    keywords: ['owner', 'transfer', 'offer', 'accept'],
    rows: [],
    Component: lazy(() => import('./sections/admin/ownership-offer-section')),
  },
  {
    id: 'admin-update', label: 'App update', group: 'Administration', Icon: ArrowDownToLine,
    visibility: 'platform-owner',
    description: 'Install newer releases of Zentra from GitHub. Zentra stops for a few minutes while it updates.',
    keywords: ['update', 'version', 'release', 'upgrade'],
    rows: [
      { rowId: 'installed-version', label: 'Installed', keywords: ['version', 'current'] },
      { rowId: 'latest-release', label: 'Latest release', keywords: ['github', 'notes', 'upgrade'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-update-section')),
  },
  {
    id: 'admin-github', label: 'GitHub App', group: 'Administration', Icon: GithubIcon,
    visibility: 'platform-owner',
    description: 'The one GitHub App this Zentra uses to read pull requests, for every workspace.',
    keywords: ['github', 'app', 'sync', 'connection', 'replace'],
    rows: [
      { rowId: 'github-connection', label: 'Connection', keywords: ['status', 'suspended', 'uninstalled'] },
      { rowId: 'github-visibility', label: 'Who can install it', keywords: ['public', 'private', 'install', 'organization'] },
      { rowId: 'github-replace', label: 'Replace the GitHub App', keywords: ['replace', 'recreate'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-github-section')),
  },
  {
    id: 'admin-email', label: 'Email', group: 'Administration', Icon: Mail,
    visibility: 'platform-owner',
    description: 'The service that sends Zentra’s emails, for every workspace.',
    keywords: ['email', 'smtp', 'brevo', 'resend', 'ses', 'mail', 'test'],
    rows: [
      { rowId: 'email-status', label: 'Email status', keywords: ['connected', 'off', 'https'] },
      { rowId: 'email-services', label: 'Saved services', keywords: ['brevo', 'resend', 'amazon ses', 'smtp'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-email-section')),
  },
  {
    id: 'admin-server', label: 'Server', group: 'Administration', Icon: Server,
    visibility: 'platform-owner',
    description: 'How people and tools reach this Zentra.',
    keywords: ['server', 'api', 'backend', 'health', 'endpoint'],
    rows: [
      { rowId: 'zentra-address', label: 'Zentra address', keywords: ['url'] },
      { rowId: 'api-address', label: 'API address', keywords: ['endpoint', 'url'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-server-section')),
  },
  {
    id: 'admin-limits', label: 'Rate limits', group: 'Administration', Icon: Gauge,
    visibility: 'platform-owner',
    description: 'How many failed attempts Zentra allows before it makes someone wait. Lower is stricter.',
    keywords: ['rate', 'limit', 'sign-in', 'attempts', 'brute'],
    rows: [
      { rowId: 'limit-email', label: 'Failed sign-ins per email', keywords: ['sign-in', 'email', 'lockout'] },
      { rowId: 'limit-address', label: 'Failed sign-ins per network address', keywords: ['ip', 'network', 'address'] },
      { rowId: 'limit-password', label: 'Failed password changes per account', keywords: ['password', 'attempts'] },
      { rowId: 'limit-window', label: 'Window', keywords: ['minutes', 'duration'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-limits-section')),
  },
  {
    id: 'admin-flags', label: 'Feature flags', group: 'Administration', Icon: ToggleRight,
    visibility: 'platform-owner',
    description: 'Turn features on or off for everyone on this Zentra. Changes apply within a minute.',
    keywords: ['flag', 'feature', 'draft', 'ai', 'soon', 'notifications'],
    rows: [],
    Component: lazy(() => import('./sections/admin/admin-flags-section')),
  },
  {
    id: 'admin-password-resets', label: 'Password resets', group: 'Administration', Icon: LockKeyhole,
    visibility: 'platform-owner',
    description: 'Help someone who forgot their password and can’t get an email.',
    keywords: ['password', 'reset', 'recovery', 'link', 'forgot'],
    rows: [
      { rowId: 'password-reset-link', label: 'Make a reset link', keywords: ['reset link', 'one-time', 'recovery'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-password-resets-section')),
  },
  {
    id: 'admin-account-recovery', label: 'Account recovery', group: 'Administration', Icon: ShieldCheck,
    visibility: 'platform-owner',
    description: 'Schedule or cancel a 24-hour two-step sign-in reset after verifying identity outside Zentra.',
    keywords: ['account', 'recovery', 'two-step', 'mfa', 'reset', '24h', 'locked out'],
    rows: [
      { rowId: 'lookup', label: 'Find account', keywords: ['lookup', 'email', 'reference'] },
      { rowId: 'requests', label: 'Recovery requests', keywords: ['scheduled', 'cancel', 'pending'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-account-recovery-section')),
  },
  {
    id: 'admin-announcements', label: 'Announcements', group: 'Administration', Icon: Megaphone,
    visibility: 'platform-owner',
    description: 'Tell everyone in every workspace something.',
    keywords: ['announcement', 'message', 'notice', 'server-wide', 'banner', 'downtime'],
    rows: [],
    Component: lazy(() => import('./sections/admin/admin-announcements-section')),
  },
  {
    id: 'admin-maintenance', label: 'Maintenance', group: 'Administration', Icon: Wrench,
    visibility: 'platform-owner',
    description: 'Close Zentra to everyone except the platform owner while you work on it.',
    keywords: ['maintenance', 'downtime', 'offline', 'message'],
    rows: [
      { rowId: 'maintenance-mode', label: 'Maintenance mode', keywords: ['downtime', 'offline', 'close'] },
      { rowId: 'maintenance-message', label: 'Maintenance message', keywords: ['banner', 'notice', 'text'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-maintenance-section')),
  },
  {
    id: 'admin-owner', label: 'Platform owner', group: 'Administration', Icon: KeyRound,
    visibility: 'platform-owner',
    description: 'The person who runs this Zentra. There is one at a time.',
    keywords: ['owner', 'transfer', 'hand over'],
    rows: [
      { rowId: 'platform-owner', label: 'Owner', keywords: ['current', 'admin'] },
      { rowId: 'transfer-ownership', label: 'Transfer ownership', keywords: ['hand over', 'transfer', 'email'] },
    ],
    Component: lazy(() => import('./sections/admin/admin-owner-section')),
  },
]

export const DEFAULT_SECTION: SectionId = 'account'
export const GROUPS: SectionGroup[] = ['You', 'Zentra', 'Administration']
export const sectionById = (id: SectionId) => SECTIONS.find((section) => section.id === id) as SectionDef
export const isSectionId = (value: string): value is SectionId => SECTIONS.some((section) => section.id === value)
export const isAdminSection = (id: SectionId | null): boolean => Boolean(id && id.startsWith('admin-'))

export function getVisibleSections({ isPlatformOwner, hasOwnershipOffer }: { isPlatformOwner: boolean; hasOwnershipOffer: boolean }): SectionDef[] {
  return SECTIONS.filter((section) => {
    if (section.visibility === 'platform-owner') return isPlatformOwner
    if (section.visibility === 'ownership-offer') return hasOwnershipOffer && !isPlatformOwner
    return true
  })
}

export function getVisibleGroups(sections: SectionDef[]): SectionGroup[] {
  return GROUPS.filter((group) => sections.some((section) => section.group === group))
}

const asText = (t: TFunction<'settings'>) => t as unknown as (key: string) => string

/** The translatable nav name for a section. */
export function sectionLabel(section: SectionDef, t: TFunction<'settings'>): string {
  return asText(t)(`sections.${section.id}.label`)
}

/** The translatable one-line description under a section heading. */
export function sectionDescription(section: SectionDef, t: TFunction<'settings'>): string {
  return asText(t)(`sections.${section.id}.description`)
}

/** The translatable name of one row inside a section, falling back to the English definition. */
export function sectionRowLabel(sectionId: SectionId, rowId: string, fallback: string, t: TFunction<'settings'>): string {
  const key = `sections.${sectionId}.rows.${rowId}`
  return i18n.exists(`settings:${key}`, { lng: i18n.language }) ? asText(t)(key) : fallback
}

export function groupLabel(group: SectionGroup, t: TFunction<'settings'>): string {
  return asText(t)(`overlay.group.${group.toLowerCase()}`)
}
