export const API_KEY_MAX_ACTIVE = 25
export const API_KEY_MIN_EXPIRY_DAYS = 1
export const API_KEY_MAX_EXPIRY_DAYS = 730
export const API_KEY_DEFAULT_EXPIRY_DAYS = 90
export const API_KEY_EXPIRY_PRESETS = [30, 90, 365] as const
export const API_KEY_MAX_NAME_LENGTH = 80
export const API_KEY_NAME_COUNTER_THRESHOLD = 60
export const API_KEY_STALE_DAYS = 90
export const API_KEY_EXPIRING_WARN_DAYS = 14
export const API_KEY_EXPIRING_DANGER_DAYS = 3
export const API_KEY_SEARCH_THRESHOLD = 8
export const API_KEY_LIST_LIMIT = 200
export const API_KEY_DEFAULT_SCOPE = 'policies:read' as const
/** The scanner's key reads the fetch-all endpoint and nothing else; the server refuses it beside another scope. */
export const API_KEY_SCANNER_SCOPE = 'scanner:policies:read' as const

export type ApiKeyScope = typeof API_KEY_DEFAULT_SCOPE | typeof API_KEY_SCANNER_SCOPE | (string & {})

export interface ApiKey {
  id: string
  workspaceId: string
  name: string
  prefix: string
  scopes: ApiKeyScope[]
  createdBy: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string
  revokedAt: string | null
}

/** Returned once by `create`. Never store `key` in caches, storage, URLs, or logs. */
export interface CreatedApiKey extends ApiKey {
  key: string
}

export interface CreateApiKeyInput {
  name: string
  expiresInDays: number
  scopes?: ApiKeyScope[]
}

export interface ApiKeyRepository {
  list(workspaceId: string): Promise<ApiKey[]>
  create(workspaceId: string, input: CreateApiKeyInput): Promise<CreatedApiKey>
  revoke(workspaceId: string, keyId: string): Promise<ApiKey>
}
