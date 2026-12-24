import { ApiError, HttpStatus } from '@/libs/api/client'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { getMockWorkspaceAccess } from '@/libs/workspaces/mock'
import {
  API_KEY_DEFAULT_SCOPE,
  API_KEY_MAX_ACTIVE,
  API_KEY_MAX_EXPIRY_DAYS,
  API_KEY_MAX_NAME_LENGTH,
  API_KEY_MIN_EXPIRY_DAYS,
  API_KEY_SCANNER_SCOPE,
  type ApiKey,
  type ApiKeyRepository,
  type CreatedApiKey,
} from './types'

// Non-secret mock metadata only (id, name, short display prefix, timestamps). Plaintext tokens are never persisted.
const METADATA_STORE = 'policy-desk.integration-metadata.v1'
const MANAGE_KEYS_ERROR = 'Only a security admin or the owner can manage API keys.'
const ALLOWED_SCOPES = new Set<string>([API_KEY_DEFAULT_SCOPE, API_KEY_SCANNER_SCOPE])

function requireManager(workspaceId: string) {
  const { user, role } = getMockWorkspaceAccess(workspaceId)
  if (!user) throw new ApiError('Sign in before managing API keys.', HttpStatus.Unauthorized)
  if (role !== 'owner' && role !== 'security_admin') {
    throw new ApiError(MANAGE_KEYS_ERROR, HttpStatus.Forbidden)
  }
  return user
}

function readAll(): ApiKey[] {
  try {
    const raw = window.localStorage.getItem(METADATA_STORE)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // Defensive strip: never surface or keep a plaintext `key` property if anything ever wrote one.
    return parsed
      .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
      .map((row) => ({
        id: String(row.id ?? ''),
        workspaceId: String(row.workspaceId ?? ''),
        name: String(row.name ?? ''),
        prefix: String(row.prefix ?? ''),
        scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [API_KEY_DEFAULT_SCOPE],
        createdBy: typeof row.createdBy === 'string' ? row.createdBy : null,
        createdAt: String(row.createdAt ?? ''),
        lastUsedAt: typeof row.lastUsedAt === 'string' ? row.lastUsedAt : null,
        expiresAt: String(row.expiresAt ?? ''),
        revokedAt: typeof row.revokedAt === 'string' ? row.revokedAt : null,
      }))
  } catch {
    return []
  }
}

function writeAll(rows: ApiKey[]) {
  try {
    window.localStorage.setItem(METADATA_STORE, JSON.stringify(rows))
  } catch {
    throw new Error('Your browser could not save API key metadata. Check its storage settings and try again.')
  }
}

function randomUrlSafeChars(length: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let result = ''
  for (const byte of bytes) result += alphabet[byte & 63]
  return result
}

function countActive(rows: ApiKey[], workspaceId: string, nowMs: number): number {
  return rows.filter(
    (row) => row.workspaceId === workspaceId && !row.revokedAt && Date.parse(row.expiresAt) > nowMs,
  ).length
}

export const mockApiKeyRepository: ApiKeyRepository = {
  async list(workspaceId) {
    await simulateMockLoading('api-keys')
    failMockRequest('api-keys-list')
    requireManager(workspaceId)
    return readAll()
      .filter((row) => row.workspaceId === workspaceId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  },

  async create(workspaceId, input) {
    await simulateMockLoading('api-keys-create')
    failMockRequest('api-keys-create')
    const user = requireManager(workspaceId)

    const cleanName = input.name.trim()
    if (!cleanName || cleanName.length > API_KEY_MAX_NAME_LENGTH) {
      throw new ApiError(
        `Name must be 1 to ${API_KEY_MAX_NAME_LENGTH} characters.`,
        HttpStatus.UnprocessableEntity,
      )
    }

    const scopes = Array.from(new Set(input.scopes ?? [API_KEY_DEFAULT_SCOPE]))
    if (!scopes.length || scopes.some((scope) => !ALLOWED_SCOPES.has(scope))) {
      throw new ApiError(
        `Scopes must be one or more of: ${[...ALLOWED_SCOPES].join(', ')}.`,
        HttpStatus.UnprocessableEntity,
      )
    }

    if (
      !Number.isInteger(input.expiresInDays) ||
      input.expiresInDays < API_KEY_MIN_EXPIRY_DAYS ||
      input.expiresInDays > API_KEY_MAX_EXPIRY_DAYS
    ) {
      throw new ApiError(
        `Expiry is required and must be ${API_KEY_MIN_EXPIRY_DAYS} to ${API_KEY_MAX_EXPIRY_DAYS} days.`,
        HttpStatus.UnprocessableEntity,
      )
    }

    const rows = readAll()
    const nowMs = Date.now()
    if (countActive(rows, workspaceId, nowMs) >= API_KEY_MAX_ACTIVE) {
      throw new ApiError(
        `A workspace can hold ${API_KEY_MAX_ACTIVE} active API keys. Revoke one first.`,
        HttpStatus.Conflict,
      )
    }

    const prefix = `pdk_live_${randomUrlSafeChars(4)}`
    const oneTimeValue = `${prefix}${randomUrlSafeChars(39)}`
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + input.expiresInDays * 86_400_000).toISOString()
    const metadata: ApiKey = {
      id: `mock-key-${crypto.randomUUID()}`,
      workspaceId,
      name: cleanName,
      prefix,
      scopes,
      createdBy: user.id,
      createdAt,
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
    }
    // Persist metadata only; the one-time value is returned once and never stored.
    writeAll([metadata, ...rows])
    return { ...metadata, key: oneTimeValue } satisfies CreatedApiKey
  },

  async revoke(workspaceId, keyId) {
    await simulateMockLoading('api-keys-revoke')
    failMockRequest('api-keys-revoke')
    requireManager(workspaceId)
    const rows = readAll()
    const target = rows.find((row) => row.workspaceId === workspaceId && row.id === keyId)
    if (!target) throw new ApiError('API key not found.', HttpStatus.NotFound)
    if (!target.revokedAt) {
      target.revokedAt = new Date().toISOString()
      writeAll(rows)
    }
    return { ...target }
  },
}
