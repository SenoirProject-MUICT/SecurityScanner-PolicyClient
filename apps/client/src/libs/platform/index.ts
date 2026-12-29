import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiPlatformService } from './api'
import { mockPlatformService } from './mock'
import type { PlatformService } from './types'

export type * from './types'

/**
 * True when running in VITE_DATA_MODE=mock with localStorage platform mocks seeded (P-C mock specs
 * and local demos). When unseeded in mock mode, calls fall through to apiPlatformService so
 * Playwright `page.route` mocks (e.g. `fakePlatformAdmin`) intercept them directly.
 */
export function isLocalMockPlatform(): boolean {
  if (useRuntimeModeStore.getState().isProd) return false
  try {
    return (
      window.sessionStorage.getItem('e2e-platform-seeded') === '1'
      || window.localStorage.getItem('zentra.mock.setup.owner') !== null
      || window.localStorage.getItem('zentra.mock.platform.flags') !== null
      || window.localStorage.getItem('zentra.mock.platform.maintenance') !== null
      || window.localStorage.getItem('zentra.mock.platform.audit') !== null
      || window.localStorage.getItem('zentra.mock.platform.email') !== null
    )
  } catch {
    return false
  }
}

export const platformService: PlatformService = {
  getFlags: () => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getFlags(),
  setFlag: (key, enabled, note) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).setFlag(key, enabled, note),
  getFeatures: () => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getFeatures(),
  getPublicFeatures: () => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getPublicFeatures(),
  getPublicMaintenance: () => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getPublicMaintenance(),
  getMaintenance: () => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getMaintenance(),
  setMaintenance: (input) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).setMaintenance(input),
  getAudit: (area, limit, before) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getAudit(area, limit, before),
  getEmailSettings: () => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getEmailSettings(),
  createEmailService: (input) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).createEmailService(input),
  updateEmailService: (id, input) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).updateEmailService(id, input),
  deleteEmailService: (id) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).deleteEmailService(id),
  startEmailTest: (id, input, key) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).startEmailTest(id, input, key),
  getEmailTest: (testId) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).getEmailTest(testId),
  setActiveEmail: (input) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).setActiveEmail(input),
  createPasswordResetLink: (input, idempotencyKey) => (isLocalMockPlatform() ? mockPlatformService : apiPlatformService).createPasswordResetLink(input, idempotencyKey),
}
