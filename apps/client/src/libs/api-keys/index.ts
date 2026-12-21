import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiKeyApiRepository } from './api'
import { mockApiKeyRepository } from './mock'
import type { CreateApiKeyInput } from './types'

export * from './types'
export * from './describe'

const repository = useRuntimeModeStore.getState().isProd ? apiKeyApiRepository : mockApiKeyRepository

export const listApiKeys = (workspaceId: string) => repository.list(workspaceId)
/**
 * Calls the create endpoint and returns the one-time secret in memory.
 * Callers must keep `key` out of caches, storage, URLs, logs, and telemetry.
 */
export const createApiKey = (workspaceId: string, input: CreateApiKeyInput) => repository.create(workspaceId, input)
export const revokeApiKey = (workspaceId: string, keyId: string) => repository.revoke(workspaceId, keyId)
