import { apiRequest, ApiRoute } from '@/libs/api/client'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { mockSearchWorkspace } from './mock'
import { normalizeServerQuery, shouldQueryServer } from './query'
import type { ServerSearchResults } from './types'

export async function searchWorkspaceServer(
  workspaceId: string,
  rawQuery: string,
  signal?: AbortSignal,
): Promise<ServerSearchResults> {
  const query = normalizeServerQuery(rawQuery)
  if (!workspaceId || !shouldQueryServer(query)) {
    return { pull_requests: [], reviews: [] }
  }
  if (!useRuntimeModeStore.getState().isProd) {
    return mockSearchWorkspace(workspaceId, query, signal)
  }
  return apiRequest<ServerSearchResults>(ApiRoute.workspaces.search(workspaceId), {
    params: { q: query },
    signal,
  })
}
