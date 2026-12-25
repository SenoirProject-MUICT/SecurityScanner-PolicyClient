import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiAuditRepository } from './api'
import { mockAuditRepository } from './mock'

export const auditRepository = useRuntimeModeStore.getState().isProd ? apiAuditRepository : mockAuditRepository
