import { isAxiosError } from 'axios'
import { ApiError, ApiRoute, HttpMethod, apiRequest, queryString } from '@/libs/api/client'
import { UpdateRefused, type UpdateJob } from '@/libs/updates/api'
import type {
  AuditArea,
  CreatedOwnerTransfer,
  GithubAppHealth,
  OwnershipOffer,
  PlatformAuditPage,
  PlatformGithubInfo,
  PlatformGithubManifestInput,
  PlatformGithubManifestResult,
  PlatformMeInfo,
  PlatformOwnerInfo,
  PlatformRateLimits,
  PlatformUpdateInfo,
  RateLimitValues,
} from './types'

export const getPlatformMe = () => apiRequest<PlatformMeInfo>(ApiRoute.platform.me)

export const getPlatformUpdate = () => apiRequest<PlatformUpdateInfo>(ApiRoute.platform.update)

export const checkPlatformUpdate = () =>
  apiRequest<PlatformUpdateInfo>(ApiRoute.platform.updateCheck, { method: HttpMethod.Post })

export async function startPlatformUpdate(version: string): Promise<UpdateJob> {
  try {
    return await apiRequest<UpdateJob>(ApiRoute.platform.update, {
      method: HttpMethod.Post,
      data: { version },
    })
  } catch (error) {
    const cause = error instanceof ApiError ? error.cause : null
    const detail = isAxiosError<{ detail?: { message?: string; manualSteps?: string[] } }>(cause)
      ? cause.response?.data?.detail
      : undefined
    if (detail?.message) throw new UpdateRefused(detail.message, detail.manualSteps ?? [])
    throw error
  }
}

export const getPlatformGithub = () => apiRequest<PlatformGithubInfo>(ApiRoute.platform.github)

export function startPlatformGithubManifest(input: PlatformGithubManifestInput) {
  const data: Record<string, unknown> = { target: input.target }
  if (input.target === 'organization' && input.organization) data.organization = input.organization
  if (input.public !== undefined) data.public = input.public
  if (input.replace) data.replace = true
  if (input.confirmSlug !== undefined) data.confirmSlug = input.confirmSlug
  return apiRequest<PlatformGithubManifestResult>(ApiRoute.platform.githubAppManifest, {
    method: HttpMethod.Post,
    data,
  })
}

export const getGithubAppHealth = () => apiRequest<GithubAppHealth>(ApiRoute.github.appHealth)

export const getPlatformRateLimits = () => apiRequest<PlatformRateLimits>(ApiRoute.platform.rateLimits)

export const putPlatformRateLimits = (input: {
  values: Partial<RateLimitValues>
  version: number
  note?: string | null
}) =>
  apiRequest<PlatformRateLimits>(ApiRoute.platform.rateLimits, {
    method: HttpMethod.Put,
    data: input.note ? { values: input.values, version: input.version, note: input.note } : { values: input.values, version: input.version },
  })

export const resetPlatformRateLimits = () =>
  apiRequest<PlatformRateLimits>(ApiRoute.platform.rateLimits, { method: HttpMethod.Delete })

export function getPlatformAudit(area: AuditArea, limit = 5, before?: number) {
  const params: Record<string, string> = { area, limit: String(limit) }
  if (before !== undefined) params.before = String(before)
  return apiRequest<PlatformAuditPage>(`${ApiRoute.platform.audit}?${queryString(params)}`)
}

export const getPlatformOwner = () => apiRequest<PlatformOwnerInfo>(ApiRoute.platform.owner)

export const createOwnerTransfer = (input: { email: string; password: string }) =>
  apiRequest<CreatedOwnerTransfer>(ApiRoute.platform.ownerTransfers, {
    method: HttpMethod.Post,
    data: input,
  })

export const cancelOwnerTransfer = (transferId: string) =>
  apiRequest<void>(ApiRoute.platform.ownerTransfer(transferId), { method: HttpMethod.Delete })

export async function getOwnershipOffer(): Promise<OwnershipOffer | null> {
  const data = await apiRequest<OwnershipOffer | '' | null>(ApiRoute.me.ownershipOffer)
  if (!data || typeof data !== 'object' || !('id' in data)) return null
  return data
}

export const acceptOwnershipOffer = (transferId: string) =>
  apiRequest<{ isPlatformOwner: boolean }>(ApiRoute.me.ownershipOfferAccept(transferId), {
    method: HttpMethod.Post,
  })

export const declineOwnershipOffer = (transferId: string) =>
  apiRequest<void>(ApiRoute.me.ownershipOfferDecline(transferId), {
    method: HttpMethod.Post,
  })
