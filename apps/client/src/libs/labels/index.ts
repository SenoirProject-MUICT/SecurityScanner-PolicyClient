import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { mockLabelRepository } from './mock'
import { apiLabelRepository } from './api'
import type { LabelInput, PolicyChoice } from './types'

export type { LabelInput, LabelRepository, PolicyChoice, PolicyLabel } from './types'
const repository = useRuntimeModeStore.getState().isProd ? apiLabelRepository : mockLabelRepository
export const listLabels = (workspaceId: string) => repository.list(workspaceId)
export const createLabel = (input: LabelInput, ownerId: string, createdBy: string, workspaceId: string) => repository.create(input, ownerId, createdBy, workspaceId)
export const updateLabel = (id: string, input: LabelInput, workspaceId: string) => repository.update(id, input, workspaceId)
export const deleteLabel = (id: string, workspaceId: string, removeFromPolicies?: boolean) => repository.delete(id, workspaceId, removeFromPolicies)
export const chooseLabelPolicies = (id: string, choice: PolicyChoice, workspaceId: string) => repository.choosePolicies(id, choice, workspaceId)
export const mergeLabel = (id: string, targetId: string, workspaceId: string) => repository.merge(id, targetId, workspaceId)
