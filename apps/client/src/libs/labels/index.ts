import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { mockLabelRepository } from './mock'
import { apiLabelRepository } from './api'
import type { LabelInput } from './types'

export type { LabelInput, LabelRepository, PolicyLabel } from './types'
const repository = useRuntimeModeStore.getState().isProd ? apiLabelRepository : mockLabelRepository
export const listLabels = (workspaceId: string) => repository.list(workspaceId)
export const createLabel = (input: LabelInput, ownerId: string, createdBy: string, workspaceId: string) => repository.create(input, ownerId, createdBy, workspaceId)
export const updateLabel = (id: string, input: LabelInput, workspaceId: string) => repository.update(id, input, workspaceId)
export const deleteLabel = (id: string, workspaceId: string, removeFromPolicies?: boolean) => repository.delete(id, workspaceId, removeFromPolicies)
export const mergeLabel = (id: string, targetId: string, workspaceId: string) => repository.merge(id, targetId, workspaceId)
