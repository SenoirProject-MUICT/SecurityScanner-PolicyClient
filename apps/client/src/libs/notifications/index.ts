import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiNotificationRepository } from './api'
import { mockNotificationRepository } from './mock'

export type * from './types'
export const notificationRepository = useRuntimeModeStore.getState().isProd ? apiNotificationRepository : mockNotificationRepository
