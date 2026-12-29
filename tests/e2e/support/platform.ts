import type { Page } from '@playwright/test'
import type { Announcement } from '../../../apps/client/src/libs/announcements/types'

export const MOCK_OWNER_ID = 'mock-e2e-admin'

export type PlatformAnnouncementSeed = {
  items?: Announcement[]
  totalUsers?: number
  confirmed?: Record<string, number>
}

export type PlatformSeed = {
  owner?: boolean
  flags?: Partial<Record<'draftWithAi' | 'notifications' | 'thaiLanguage', boolean>>
  flagsError?: '500' | '403' | 'load'
  maintenance?: {
    enabled?: boolean
    message?: string
    backAt?: string | null
    note?: string | null
    startedAt?: string | null
    version?: number
  }
  maintenanceError?: '403' | '409' | '500' | 'load'
  audit?: Record<string, Array<{ id: number; at: string; actorName: string; summary: string; note: string | null }>>
  auditError?: 'load'
  announcements?: PlatformAnnouncementSeed
}

/** Seeds platform administration mock state once per tab before page.goto. */
export async function seedPlatform(page: Page, seed: PlatformSeed = {}) {
  await page.addInitScript(({ values, ownerId }) => {
    if (sessionStorage.getItem('e2e-platform-seeded')) return
    sessionStorage.setItem('e2e-platform-seeded', '1')
    if (values.owner) localStorage.setItem('zentra.mock.setup.owner', ownerId)
    else localStorage.removeItem('zentra.mock.setup.owner')

    if (values.flags) localStorage.setItem('zentra.mock.platform.flags', JSON.stringify(values.flags))
    if (values.flagsError) localStorage.setItem('zentra.mock.platform.flags.error', values.flagsError)
    else localStorage.removeItem('zentra.mock.platform.flags.error')

    if (values.maintenance) {
      localStorage.setItem('zentra.mock.platform.maintenance', JSON.stringify({
        enabled: false,
        message: 'Zentra is down for planned maintenance. Your policies and reviews are safe.',
        backAt: null,
        note: null,
        startedAt: null,
        version: 1,
        ...values.maintenance,
      }))
    }
    if (values.maintenanceError) localStorage.setItem('zentra.mock.platform.maintenance.error', values.maintenanceError)
    else localStorage.removeItem('zentra.mock.platform.maintenance.error')

    if (values.audit) localStorage.setItem('zentra.mock.platform.audit', JSON.stringify(values.audit))
    if (values.auditError) localStorage.setItem('zentra.mock.platform.audit.error', values.auditError)
    else localStorage.removeItem('zentra.mock.platform.audit.error')

    if (values.announcements) localStorage.setItem('zentra.mock.platform.announcements', JSON.stringify(values.announcements))
  }, { values: seed, ownerId: MOCK_OWNER_ID })
}
