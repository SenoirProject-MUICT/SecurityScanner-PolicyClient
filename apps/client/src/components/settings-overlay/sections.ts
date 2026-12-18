import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { Bell, History, Info, SlidersHorizontal, UserRound, type LucideIcon } from 'lucide-react'

export type SectionId = 'account' | 'appearance' | 'notifications' | 'whats-new' | 'about'
export type SectionGroup = 'You' | 'Zentra'

export type SettingsRowEntry = { rowId: string; label: string; keywords: string[] }

export type SectionDef = {
  id: SectionId
  label: string
  description: string
  group: SectionGroup
  Icon: LucideIcon
  /** What a person might type to find it. */
  keywords: string[]
  rows: SettingsRowEntry[]
  Component: LazyExoticComponent<ComponentType>
}

// Administration is not listed on purpose: it ships with its own package and stays out of the
// registry (and so out of the nav, search and deep links) until then.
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
      { rowId: 'sign-out', label: 'Sign out', keywords: ['log out', 'logout', 'session'] },
    ],
    Component: lazy(() => import('./sections/account-section')),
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
    ],
    Component: lazy(() => import('./sections/about-section')),
  },
]

export const DEFAULT_SECTION: SectionId = 'account'
export const GROUPS: SectionGroup[] = ['You', 'Zentra']
export const sectionById = (id: SectionId) => SECTIONS.find((section) => section.id === id) as SectionDef
export const isSectionId = (value: string): value is SectionId => SECTIONS.some((section) => section.id === value)
