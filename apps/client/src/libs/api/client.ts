import axios, { type AxiosInstance, type AxiosRequestConfig, type AxiosResponse } from 'axios'
import { ApiRoute, HttpStatus } from './routes'
import { apiBaseUrl } from './config'
import { captureApiSession, checkDisplayedApiSession, clearApiSession, isSameApiSession, notifyApiAuthChange, readApiSession, saveApiSession, type ApiSession, type SessionSnapshot } from '@/libs/auth/session'
import { BRAND } from '@/constants/brand'
import { useMaintenanceStore } from '@/stores/maintenance-store'
import { useUpdatingStore } from '@/stores/updating-store'
import { queryClient } from './query-client'

export { apiBaseUrl } from './config'
export { ApiRoute, HttpMethod, HttpStatus } from './routes'

const OWNER_ONLY_QUERY_KEYS = [
  ['platform', 'update'],
  ['platform', 'github'],
  ['platform', 'server'],
  ['platform', 'email'],
  ['platform', 'limits'],
  ['platform', 'flags'],
  ['platform', 'maintenance'],
  ['platform', 'owner'],
  ['platform', 'audit'],
] as const

/** Purge owner-only cached data and clear platform-owner status immediately on any /platform/* 403. */
export function clearPlatformOwnerCache() {
  for (const queryKey of OWNER_ONLY_QUERY_KEYS) {
    queryClient.removeQueries({ queryKey })
  }
  queryClient.setQueryData(['platform', 'me'], (current: { setupCompleted?: boolean } | undefined) => ({
    isPlatformOwner: false,
    setupCompleted: current?.setupCompleted ?? true,
  }))
  queryClient.setQueryData(['setup', 'platform-me'], (current: { setupCompleted?: boolean } | undefined) => ({
    isPlatformOwner: false,
    setupCompleted: current?.setupCompleted ?? true,
  }))
  void queryClient.invalidateQueries({ queryKey: ['platform', 'me'] })
  void queryClient.invalidateQueries({ queryKey: ['setup', 'platform-me'] })
}

export class ApiError extends Error {
  readonly status: number
  /** How long the server asked us to wait, in seconds, from a 429 response's Retry-After header. */
  readonly retryAfterSeconds?: number
  /** A 409 "already a member" answer names the workspace so the app can open it. */
  readonly workspaceId?: string
  /** A machine-readable reason, from error bodies shaped `{detail: {reason, message}}`. */
  readonly reason?: string
  /** Per-field validation messages, from error bodies shaped `{detail: {fields: {...}}}`. */
  readonly fields?: Record<string, string>
  /** Optional ISO timestamp when maintenance is expected to end. */
  readonly backAt?: string | null
  /** The `code` of an error body shaped `{detail: {code, fix, ...}}`, plus that whole detail object. */
  readonly code?: string
  readonly body?: Record<string, unknown>
  readonly url?: string

  constructor(
    message: string,
    status: number,
    options: ErrorOptions & {
      retryAfterSeconds?: number
      workspaceId?: string
      reason?: string
      fields?: Record<string, string>
      backAt?: string | null
      code?: string
      body?: Record<string, unknown>
      url?: string
    } = {},
  ) {
    const { retryAfterSeconds, workspaceId, reason, fields, backAt, code, body, url, ...errorOptions } = options
    super(message, errorOptions)
    this.name = 'ApiError'
    if (reason !== undefined) this.reason = reason
    if (fields !== undefined) this.fields = fields
    if (backAt !== undefined) this.backAt = backAt
    if (code !== undefined) this.code = code
    if (body !== undefined) this.body = body
    if (url !== undefined) this.url = url
    this.status = status
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds
    if (workspaceId !== undefined) this.workspaceId = workspaceId
  }
}

const http: AxiosInstance = axios.create({
  baseURL: apiBaseUrl,
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
})

// Everything waits on a renewal, sign-out included. Running out of time is a temporary failure, so
// the login is kept; the server still accepts the old token if it renewed without us hearing.
const REFRESH_TIME_LIMIT_MS = 10_000

let refreshInFlight: { snapshot: SessionSnapshot | null; promise: Promise<ApiSession | null> } | null = null

function getAccessToken(accessToken: string | null | undefined) {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
}

function isUnauthorizedResponse(error: unknown, authenticate: boolean, path: string): boolean {
  return Boolean(axios.isAxiosError(error) && error.response?.status === HttpStatus.Unauthorized && authenticate && path !== ApiRoute.auth.refresh)
}

function expireSession() {
  clearApiSession()
  notifyApiAuthChange(null)
}

const CREDENTIAL_PATHS = new Set<string>([
  ApiRoute.auth.signIn,
  ApiRoute.auth.signUp,
  ApiRoute.auth.registrationEmail,
  ApiRoute.auth.inspectRegistrationEmail,
  ApiRoute.setup.ownerAccount,
  ApiRoute.auth.changePassword,
  ApiRoute.auth.emailConfirmationComplete,
  ApiRoute.auth.accountDeletionConfirmation,
  ApiRoute.auth.accountDeletionAccept,
  ApiRoute.auth.accountDeletionStatus,
  ApiRoute.auth.passwordResets,
  ApiRoute.auth.passwordResetsComplete,
  ApiRoute.platform.ownerTransfers,
  ApiRoute.platform.passwordResetLinks,
])

function isCredentialPath(path: string): boolean {
  const pathname = path.split('?', 1)[0] ?? path
  return (
    CREDENTIAL_PATHS.has(pathname)
    || pathname === ApiRoute.apiKeys.collection
    || pathname.startsWith(`${ApiRoute.apiKeys.collection}/`)
    || pathname === ApiRoute.platform.emailServices
    || pathname.startsWith(`${ApiRoute.platform.emailServices}/`)
    || pathname.includes('/email-invites')
  )
}

function toApiError(error: unknown, redactCause = false): unknown {
  if (axios.isAxiosError<ErrorBody>(error)) {
    // Without a response the transport words ("Network Error", "timeout of 10000ms exceeded") tell
    // people nothing, and they would surface on every screen. A cancelled request keeps its own
    // message so callers that check for cancellation behave as before.
    if (!error.response) {
      const cancelled = axios.isCancel(error) || error.code === 'ERR_CANCELED'
      return new ApiError(cancelled ? error.message : `Could not reach ${BRAND.name}. Check your connection and try again.`, 0, redactCause ? {} : { cause: error })
    }
    const data = error.response.data
    // Retry-After is a plain number of seconds; anything else means "no wait given".
    const retryAfter = Number(error.response.headers?.['retry-after'])
    const reason = errorReason(data?.detail)
    const fields = errorFields(data?.detail) ?? topLevelFields(data?.fields)
    const backAt = errorBackAt(data?.detail)
    const message = errorDetail(data?.detail) || data?.error || error.message || 'API request failed.'
    if (error.response.status === HttpStatus.ServiceUnavailable && reason === 'maintenance') {
      useMaintenanceStore.getState().activate({ message, backAt })
    }
    if (error.response.status === HttpStatus.ServiceUnavailable && reason === 'updating') {
      useUpdatingStore.getState().activate({
        message,
        unavailable: errorBody(data?.detail)?.state === 'rollback-failed',
      })
    }
    return new ApiError(message, error.response.status, {
      ...(redactCause ? {} : { cause: error }),
      reason,
      fields,
      backAt,
      code: errorCode(data?.detail) ?? (typeof data?.code === 'string' ? data.code : undefined),
      // Some codes (owner_transfer_required) carry extra top-level fields, such as blockers and revision.
      body: errorBody(data?.detail) ?? (data && typeof data === 'object' ? data as Record<string, unknown> : undefined),
      url: typeof data?.url === 'string' ? data.url : undefined,
      retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : undefined,
      workspaceId: typeof data?.workspaceId === 'string' ? data.workspaceId : undefined,
    })
  }
  return error
}

async function normalizeError(error: unknown, redactCause = false): Promise<unknown> {
  if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
    try {
      const text = await error.response.data.text()
      const parsed: unknown = JSON.parse(text)
      if (parsed && typeof parsed === 'object') {
        error.response.data = parsed
      }
    } catch { /* non-JSON blob error bodies fall back to the generic status message */ }
  }
  return toApiError(error, redactCause)
}

type ApiRequestConfig = AxiosRequestConfig & { retryUnauthorized?: boolean }

const NON_ROLE_FORBIDDEN_CODES = new Set([
  'self_recovery_requires_server',
  'proof_required',
])

function shouldClearPlatformOwnerCache(error: unknown, path: string): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.status !== HttpStatus.Forbidden) return false
  if (!path.startsWith('/platform/') || path === ApiRoute.platform.me) return false
  if (error.code && NON_ROLE_FORBIDDEN_CODES.has(error.code)) return false
  return true
}

export async function apiResponse<T>(path: string, { retryUnauthorized = true, ...config }: ApiRequestConfig = {}, authenticate = true): Promise<{ data: T; headers: AxiosResponse['headers'] }> {
  const session: ApiSession | null = authenticate ? readApiSession() : null
  if (authenticate && !checkDisplayedApiSession(session)) throw new Error('Your session ended. Sign in again.')
  const captured = session ? captureApiSession() : null
  const snapshot = captured?.accessToken === session?.accessToken ? captured : null
  const multipartUpload = config.data instanceof FormData
  const requestConfig: AxiosRequestConfig = {
    ...config,
    headers: {
      ...config.headers,
      // The instance sends JSON by default, and with that content type axios serialises a
      // FormData body as JSON. A multipart upload keeps its own content type instead, so
      // the transport attaches the boundary and the file reaches the server intact.
      ...(multipartUpload ? { 'Content-Type': 'multipart/form-data' } : {}),
      ...getAccessToken(session?.accessToken),
    },
  }

  try {
    const response = await http.request<T>({ url: path, ...requestConfig })
    return { data: response.data, headers: response.headers }
  } catch (error) {
    if (session && isUnauthorizedResponse(error, authenticate, path)) {
      assertCurrentSession(snapshot)
      const refreshToken = session.refreshToken
      if (refreshToken) {
        const refreshed = await refreshSession(refreshToken, snapshot)
        assertCurrentSession(snapshot)
        if (refreshed) {
          if (!retryUnauthorized) throw await normalizeError(error, isCredentialPath(path))
          const retryConfig: AxiosRequestConfig = {
            ...requestConfig,
            headers: { ...requestConfig.headers, Authorization: `Bearer ${refreshed.accessToken}` },
          }
          try {
            const retried = await http.request<T>({ url: path, ...retryConfig })
            return { data: retried.data, headers: retried.headers }
          } catch (retryError) {
            if (isUnauthorizedResponse(retryError, authenticate, path)) {
              assertCurrentSession(snapshot)
              expireSession()
            }
            const mappedRetry = await normalizeError(retryError, isCredentialPath(path))
            if (shouldClearPlatformOwnerCache(mappedRetry, path)) {
              clearPlatformOwnerCache()
            }
            throw mappedRetry
          }
        }
      }
      expireSession()
    }

    const mapped = await normalizeError(error, isCredentialPath(path))
    if (shouldClearPlatformOwnerCache(mapped, path)) {
      clearPlatformOwnerCache()
    }
    throw mapped
  }
}

export async function apiRequest<T>(path: string, config: ApiRequestConfig = {}, authenticate = true): Promise<T> {
  return (await apiResponse<T>(path, config, authenticate)).data
}

type DetailObject = {
  code?: string
  fix?: string
  reason?: string
  message?: string
  backAt?: string | null
  fields?: Record<string, string>
}

type FieldErrorItem = { path?: string; message?: string }
type ErrorBody = {
  detail?: string | DetailObject | Array<{ loc?: Array<string | number>; msg?: string }>
  code?: string
  fields?: FieldErrorItem[]
  error?: string
  workspaceId?: string
  url?: string
}

function topLevelFields(items: ErrorBody['fields']): Record<string, string> | undefined {
  if (!Array.isArray(items)) return undefined
  const entries = items
    .filter((item): item is { path: string; message: string } => typeof item?.path === 'string' && typeof item?.message === 'string')
    .map((item) => [item.path, item.message] as const)
  return entries.length ? Object.fromEntries(entries) : undefined
}

function errorReason(detail: ErrorBody['detail']) {
  return detail && typeof detail === 'object' && !Array.isArray(detail) && typeof detail.reason === 'string' ? detail.reason : undefined
}

function errorCode(detail: ErrorBody['detail']) {
  return detail && typeof detail === 'object' && !Array.isArray(detail) && typeof detail.code === 'string' ? detail.code : undefined
}

function errorBody(detail: ErrorBody['detail']): Record<string, unknown> | undefined {
  return detail && typeof detail === 'object' && !Array.isArray(detail) ? { ...detail } : undefined
}

function errorFields(detail: ErrorBody['detail']): Record<string, string> | undefined {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail) || !detail.fields || typeof detail.fields !== 'object') return undefined
  const entries = Object.entries(detail.fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return entries.length ? Object.fromEntries(entries) : undefined
}

function errorBackAt(detail: ErrorBody['detail']) {
  return detail && typeof detail === 'object' && !Array.isArray(detail) && (typeof detail.backAt === 'string' || detail.backAt === null) ? detail.backAt : undefined
}

/** FastAPI sends request validation errors as a list of fields; turn it into one readable line. */
function errorDetail(detail: ErrorBody['detail']) {
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    if (detail.message) return detail.message
    if (detail.fields) return Object.values(detail.fields)[0]
    return detail.fix
  }
  if (!Array.isArray(detail)) return detail
  return detail.map(({ loc, msg }) => {
    const field = String(loc?.at(-1) ?? 'Request').replaceAll('_', ' ')
    return `${field.charAt(0).toUpperCase()}${field.slice(1)}: ${msg ?? 'is not valid'}`
  }).join('. ')
}

export function queryString(values: Record<string, string>) { return new URLSearchParams(values).toString() }

/** A multipart body carrying one file under the field name the upload endpoints expect. */
export function fileUploadForm(file: File) {
  const form = new FormData()
  form.append('file', file)
  return form
}

function assertCurrentSession(snapshot: SessionSnapshot | null) {
  if (!isSameApiSession(snapshot)) throw new Error('Your session ended. Sign in again.')
}

function refreshSession(refreshToken: string, snapshot: SessionSnapshot | null) {
  if (refreshInFlight && isSameApiSession(refreshInFlight.snapshot)) return refreshInFlight.promise

  const promise = requestRefresh(refreshToken, snapshot).finally(() => {
    if (refreshInFlight?.promise === promise) refreshInFlight = null
  })
  refreshInFlight = { snapshot, promise }
  return promise
}

async function requestRefresh(refreshToken: string, snapshot: SessionSnapshot | null) {
  let session: ApiSession
  try {
    const { data } = await http.post<{ session: ApiSession }>(ApiRoute.auth.refresh, { refreshToken }, { timeout: REFRESH_TIME_LIMIT_MS })
    session = data.session
  } catch (error) {
    assertCurrentSession(snapshot)
    if (axios.isAxiosError(error) && error.response?.status === HttpStatus.Unauthorized) return null
    // Propagate temporary failures without exposing the refresh request body.
    throw toApiError(error, true)
  }
  assertCurrentSession(snapshot)
  saveApiSession(session, { isRefresh: true })
  return session
}
