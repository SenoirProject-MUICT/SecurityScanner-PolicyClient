import { isAxiosError } from 'axios'
import { ApiError, ApiRoute, HttpMethod, apiRequest, queryString } from '@/libs/api/client'
import { UpdateRefused, type UpdateJob } from '@/libs/updates/api'
import type {
  AuditArea,
  CreatedOwnerTransfer,
  CreatePasswordResetLinkInput,
  EmailServiceItem,
  EmailSettings,
  EmailTestResult,
  PlatformFlagKey,
  FeatureMap,
  GithubAppHealth,
  NewEmailServiceInput,
  OwnershipOffer,
  PasswordResetLinkResult,
  PlatformAuditPage,
  PlatformFlag,
  PlatformGithubInfo,
  PublicFeatures,
  PlatformGithubManifestInput,
  PlatformGithubManifestResult,
  PlatformMaintenance,
  PlatformMeInfo,
  PlatformOwnerInfo,
  PlatformRateLimits,
  PlatformServer,
  PlatformService,
  PlatformUpdateInfo,
  PublicMaintenance,
  RateLimitValues,
  SetActiveEmailInput,
  SetMaintenanceInput,
  StartEmailTestInput,
  UpdateEmailServiceInput,
} from './types'

export const getPlatformMe = () => apiRequest<PlatformMeInfo>(ApiRoute.platform.me)

export const getPlatformServer = () => apiRequest<PlatformServer>(ApiRoute.platform.server)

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

export const cancelPlatformUpdate = (token?: string) =>
  apiRequest<{ cancelled: boolean; version: string | null }>(ApiRoute.platform.update, {
    method: HttpMethod.Delete,
    ...(token ? { headers: { 'X-Update-Token': token } } : {}),
  })

export const getPlatformGithub = () => apiRequest<PlatformGithubInfo>(ApiRoute.platform.github)

export function startPlatformGithubManifest(input: PlatformGithubManifestInput) {
  const data: Record<string, unknown> = { target: input.target }
  if (input.target === 'organization' && input.organization) data.organization = input.organization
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

export const getPlatformFlags = () => apiRequest<PlatformFlag[]>(ApiRoute.platform.flags)

export const putPlatformFlag = (key: PlatformFlagKey, enabled: boolean, note?: string | null) =>
  apiRequest<PlatformFlag>(ApiRoute.platform.flag(key), {
    method: HttpMethod.Put,
    data: note ? { enabled, note } : { enabled },
  })

export const getFeatures = () => apiRequest<FeatureMap>(ApiRoute.features)

export const getPublicFeatures = () =>
  apiRequest<PublicFeatures>(ApiRoute.featuresPublic, {}, false)

export const getPublicMaintenance = () =>
  apiRequest<PublicMaintenance>(ApiRoute.maintenance, {}, false)

export const getPlatformMaintenance = () =>
  apiRequest<PlatformMaintenance>(ApiRoute.platform.maintenance)

export const putPlatformMaintenance = (input: SetMaintenanceInput) =>
  apiRequest<PlatformMaintenance>(ApiRoute.platform.maintenance, {
    method: HttpMethod.Put,
    data: input,
  })

export function getPlatformAudit(area: AuditArea, limit = 5, before?: number | null) {
  const params: Record<string, string> = { area, limit: String(limit) }
  if (before !== undefined && before !== null) params.before = String(before)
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

export const getPlatformEmail = () => apiRequest<EmailSettings>(ApiRoute.platform.email)

export const createPlatformEmailService = (input: NewEmailServiceInput) =>
  apiRequest<EmailServiceItem>(ApiRoute.platform.emailServices, {
    method: HttpMethod.Post,
    data: input,
  })

export const updatePlatformEmailService = (id: string, input: UpdateEmailServiceInput) =>
  apiRequest<EmailServiceItem>(ApiRoute.platform.emailService(id), {
    method: HttpMethod.Patch,
    data: input,
  })

export const deletePlatformEmailService = (id: string) =>
  apiRequest<void>(ApiRoute.platform.emailService(id), {
    method: HttpMethod.Delete,
  })

export const startPlatformEmailTest = (
  id: string,
  input: StartEmailTestInput,
  idempotencyKey: string,
) =>
  apiRequest<EmailTestResult>(ApiRoute.platform.emailServiceTests(id), {
    method: HttpMethod.Post,
    data: input,
    headers: { 'Idempotency-Key': idempotencyKey },
  })

export const getPlatformEmailTest = (testId: string) =>
  apiRequest<EmailTestResult>(ApiRoute.platform.emailTest(testId))

export const setActivePlatformEmail = (input: SetActiveEmailInput) =>
  apiRequest<EmailSettings>(ApiRoute.platform.emailActive, {
    method: HttpMethod.Put,
    data: input,
  })

export const createPlatformPasswordResetLink = (
  input: CreatePasswordResetLinkInput,
  idempotencyKey: string,
) =>
  apiRequest<PasswordResetLinkResult>(ApiRoute.platform.passwordResetLinks, {
    method: HttpMethod.Post,
    data: input.note ? { currentPassword: input.currentPassword, email: input.email, note: input.note } : { currentPassword: input.currentPassword, email: input.email },
    headers: { 'Idempotency-Key': idempotencyKey },
  })

export const apiPlatformService: PlatformService = {
  getFlags: getPlatformFlags,
  setFlag: putPlatformFlag,
  getFeatures,
  getPublicFeatures,
  getPublicMaintenance,
  getMaintenance: getPlatformMaintenance,
  setMaintenance: putPlatformMaintenance,
  getAudit: getPlatformAudit,
  getEmailSettings: getPlatformEmail,
  createEmailService: createPlatformEmailService,
  updateEmailService: updatePlatformEmailService,
  deleteEmailService: deletePlatformEmailService,
  startEmailTest: startPlatformEmailTest,
  getEmailTest: getPlatformEmailTest,
  setActiveEmail: setActivePlatformEmail,
  createPasswordResetLink: createPlatformPasswordResetLink,
}
