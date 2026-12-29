import type { Page } from '@playwright/test'

export const NOTIFICATIONS_KEY = 'policy-desk.mock-notifications.v1'

export type SeedNotification = {
  id?: string
  title: string
  minutesAgo?: number
  read?: boolean
  category?: 'app' | 'workspace' | 'account'
  type?: string
  body?: string | null
  link?: string | null
  data?: Record<string, unknown>
  workspace?: { id: string; name: string } | null
}

const MINUTE = 60_000

/** The rows the mock client keeps in localStorage; newest first order is the client's job. */
export function toRows(items: SeedNotification[], now = Date.now()) {
  return items.map((item, index) => ({
    id: item.id ?? `n${index + 1}`,
    category: item.category ?? 'workspace',
    type: item.type ?? 'workspace.member_joined',
    title: item.title,
    body: item.body ?? null,
    link: item.link === undefined ? '/policies' : item.link,
    ...(item.data ? { data: item.data } : {}),
    workspace: item.workspace === undefined ? { id: 'ws-acme', name: 'Acme Security' } : item.workspace,
    createdAt: new Date(now - (item.minutesAgo ?? index + 1) * MINUTE).toISOString(),
    readAt: item.read ? new Date(now).toISOString() : null,
  }))
}

/** Call before the page loads. Seeds once per tab, so reloads keep what the test changed. */
export async function seedNotifications(page: Page, items: SeedNotification[], now?: number) {
  const rows = toRows(items, now)
  await page.addInitScript(({ key, value }) => {
    if (sessionStorage.getItem('e2e-notifications')) return
    localStorage.setItem(key, JSON.stringify(value))
    sessionStorage.setItem('e2e-notifications', '1')
  }, { key: NOTIFICATIONS_KEY, value: rows })
}

/** Add one notification to the running page, as if the server created it. */
export async function arrive(page: Page, item: SeedNotification & { createdAt?: string }) {
  await page.evaluate(({ key, row }) => {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
    rows.push(row)
    localStorage.setItem(key, JSON.stringify(rows))
  }, { key: NOTIFICATIONS_KEY, row: { ...toRows([item])[0], id: item.id ?? `arrived-${Date.now()}`, createdAt: item.createdAt ?? new Date().toISOString() } })
}

export const storedRows = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]') as Array<{ id: string; readAt: string | null }>, NOTIFICATIONS_KEY)

/** English and Thai both name the bell "Notifications" / "การแจ้งเตือน". */
export const bell = (page: Page) => page.getByRole('button', { name: /^(Notifications|การแจ้งเตือน)/ }).filter({ visible: true })
export const panel = (page: Page) => page.getByRole('dialog', { name: 'Notifications' })
