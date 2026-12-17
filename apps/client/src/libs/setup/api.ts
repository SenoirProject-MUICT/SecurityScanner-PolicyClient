import { ApiError, apiRequest, HttpMethod, HttpStatus } from '@/libs/api/client'
import { ApiRoute } from '@/libs/api/routes'
import type { GithubSetupStatus, GithubSource, SetupService } from './types'

export const apiSetupService: SetupService = {
  async getState() {
    try {
      await apiRequest<{ setupRequired: true }>(ApiRoute.setup.state, {}, false)
      return 'required'
    } catch (cause) {
      // 404 is the server's way of saying setup is done; anything else means we cannot tell.
      if (cause instanceof ApiError && cause.status === HttpStatus.NotFound) return 'done'
      throw cause
    }
  },
  verifyCode: (code) => apiRequest(ApiRoute.setup.verifyCode, { method: HttpMethod.Post, data: { code } }, false),
  claim: (code) => apiRequest(ApiRoute.setup.claim, { method: HttpMethod.Post, data: { code } }),
  getMe: () => apiRequest(ApiRoute.platform.me),
  getGithubStatus: () => apiRequest<GithubSetupStatus>(ApiRoute.integrations.githubStatus),
  async startGithub(input) {
    const data: Record<string, unknown> = { target: input.target }
    if (input.target === 'organization') data.organization = input.organization
    try {
      const { postUrl, manifest } = await apiRequest<{ postUrl: string; manifest: unknown }>(ApiRoute.platform.githubAppManifest, { method: HttpMethod.Post, data })
      return { kind: 'form', postUrl, manifest: JSON.stringify(manifest) }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === HttpStatus.Conflict) return { kind: 'exists', source: conflictSource(cause) }
      throw cause
    }
  },
}

function conflictSource(cause: ApiError): GithubSource {
  return cause.reason === 'server_settings' ? 'server_settings' : 'in_app'
}
