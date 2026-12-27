import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'

export type SeedDevice = { id: string; deviceLabel: string; createdAt: string; lastActiveAt: string; isCurrent: boolean }

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const HOUR = 3_600_000

export function device(deviceLabel: string, lastActiveAt = ago(2 * HOUR), isCurrent = false): SeedDevice {
  return { id: randomUUID(), deviceLabel, createdAt: '2020-11-28T09:00:00Z', lastActiveAt, isCurrent }
}

export const thisDevice = () => device('Chrome on macOS', ago(0), true)

/** This device first, then three others, as the design shows them. */
export const fourDevices = () => [thisDevice(), device('Safari on iPhone'), device('Firefox on Windows', '2020-12-11T09:00:00Z'), device('Unknown device', '2020-12-04T09:00:00Z')]

/** The mock account's signed-in devices. Seeded once per tab, so a sign-out in the page stays done. */
export async function seedDevices(page: Page, devices: SeedDevice[]) {
  await page.addInitScript((list) => {
    if (sessionStorage.getItem('e2e-devices-seeded')) return
    localStorage.setItem('zentra.mock.devices', JSON.stringify(list))
    sessionStorage.setItem('e2e-devices-seeded', '1')
  }, devices)
}
