import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import type { Announcement } from '../../../apps/client/src/libs/announcements/types'

export function announcementItem(id: string, fields: Partial<Announcement> = {}): Announcement {
  return {
    id, workspaceId: null, scope: 'workspace', level: 'important', state: 'active',
    headline: id, details: 'Please read the update.', linkUrl: null, createdByName: 'Alex Morgan',
    version: 1, needsAcknowledgement: true, endedAt: null,
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...fields,
  }
}

export async function enableAnnouncementFeed(page: Page) {
  await page.addInitScript(() => sessionStorage.setItem('e2e-announcement-api', '1'))
}

export async function mockAnnouncementFeed(page: Page, items: Announcement[], acknowledge?: () => number) {
  await enableAnnouncementFeed(page)
  await page.route('**/api/v1/me/announcements**', async (route) => {
    const [, id] = new URL(route.request().url()).pathname.split('/announcements')
    const announcement = items.find((entry) => entry.id === decodeURIComponent(id?.split('/')[1] ?? ''))
    if (route.request().method() === 'POST' && announcement) {
      expect(route.request().postDataJSON()).toEqual({ version: announcement.version })
      const status = acknowledge?.() ?? 200
      if (status !== 200) {
        await route.fulfill({ status, json: { detail: 'Please try again in a moment.' } })
        return
      }
      announcement.needsAcknowledgement = false
      announcement.acknowledgedAt = new Date().toISOString()
      await route.fulfill({ json: { version: announcement.version, acknowledgedAt: announcement.acknowledgedAt } })
    } else if (announcement) {
      await route.fulfill({ json: announcement })
    } else {
      await route.fulfill({ json: { items } })
    }
  })
}
