import { apiRequest, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import { API_KEY_DEFAULT_SCOPE, API_KEY_LIST_LIMIT, type ApiKey, type ApiKeyRepository, type CreatedApiKey } from './types'

const MAX_LIST_OFFSET = 100_000

export const apiKeyApiRepository: ApiKeyRepository = {
  async list(workspaceId) {
    const all: ApiKey[] = []
    let offset = 0
    while (offset <= MAX_LIST_OFFSET) {
      const qs = queryString({
        workspace_id: workspaceId,
        limit: String(API_KEY_LIST_LIMIT),
        offset: String(offset),
      })
      const page = await apiRequest<ApiKey[]>(`${ApiRoute.apiKeys.collection}?${qs}`)
      all.push(...page)
      // Backend contract: a page shorter than `limit` is the last one.
      if (page.length < API_KEY_LIST_LIMIT) break
      offset += page.length
    }
    return all
  },
  create(workspaceId, input) {
    const qs = queryString({ workspace_id: workspaceId })
    return apiRequest<CreatedApiKey>(`${ApiRoute.apiKeys.collection}?${qs}`, {
      method: HttpMethod.Post,
      data: {
        name: input.name.trim(),
        scopes: input.scopes ?? [API_KEY_DEFAULT_SCOPE],
        expiresInDays: input.expiresInDays,
      },
    })
  },
  revoke(workspaceId, keyId) {
    const qs = queryString({ workspace_id: workspaceId })
    return apiRequest<ApiKey>(`${ApiRoute.apiKeys.revoke(keyId)}?${qs}`, {
      method: HttpMethod.Post,
    })
  },
}
