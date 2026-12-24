import type { Page } from '@playwright/test'

/** Where the mock client keeps key metadata. It stands in for the server's table. */
export const API_KEYS_STORAGE_KEY = 'policy-desk.integration-metadata.v1'
export const REGULAR_SCOPE = 'policies:read'
export const SCANNER_SCOPE = 'scanner:policies:read'

export type SeedKey = {
  id: string
  workspaceId: string
  name: string
  prefix: string
  scopes: string[]
  createdBy: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string
  revokedAt: string | null
}

export const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

export function makeKey(workspaceId: string, overrides: Partial<SeedKey> & { id: string; name: string }): SeedKey {
  return {
    workspaceId,
    prefix: `pdk_live_${overrides.id.slice(0, 4).padEnd(4, 'x')}`,
    scopes: [REGULAR_SCOPE],
    createdBy: 'mock-e2e-admin',
    createdAt: daysFromNow(-30),
    lastUsedAt: daysFromNow(-1),
    expiresAt: daysFromNow(90),
    revokedAt: null,
    ...overrides,
  }
}

export async function seedApiKeys(page: Page, keys: SeedKey[]) {
  await page.evaluate(({ storageKey, rows }) => {
    localStorage.setItem(storageKey, JSON.stringify(rows))
  }, { storageKey: API_KEYS_STORAGE_KEY, rows: keys })
}

export const storedKeys = (page: Page) =>
  page.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey) ?? '[]'), API_KEYS_STORAGE_KEY) as Promise<SeedKey[]>

/** The scope list of every stored key with this name, oldest first. */
export async function storedScopes(page: Page, name: string) {
  return (await storedKeys(page))
    .filter((key) => key.name === name)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((key) => key.scopes)
}
