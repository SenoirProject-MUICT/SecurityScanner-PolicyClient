import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiDeletedWorkspaceService } from './api'
import { mockDeletedWorkspaceService } from './mock'

export type {
  DeletedWorkspace,
  DeletedWorkspacePage,
  DeletedWorkspaceService,
  DeletedWorkspaceState,
  RestoreWorkspaceInput,
  RestoredWorkspace,
} from './types'

const service = useRuntimeModeStore.getState().isProd ? apiDeletedWorkspaceService : mockDeletedWorkspaceService
export const listDeletedWorkspaces = service.listDeleted.bind(service)
export const restoreWorkspace = service.restore.bind(service)
