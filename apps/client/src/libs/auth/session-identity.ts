export type SessionIdentity = { sub: string; sessionId: string }
export type SessionSnapshot = { epoch: number; accessToken: string }

/**
 * Read-only JWT claim reader for checking whether two access tokens belong to the same login.
 * Never used for authorization decisions; the server always verifies the token.
 */
export function readTokenSessionIdentity(accessToken: string): SessionIdentity | null {
  const parts = accessToken.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown> | null
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
    const sub = payload.sub
    const sessionId = payload.session_id
    if (typeof sub !== 'string' || !sub || typeof sessionId !== 'string' || !sessionId) return null
    return { sub, sessionId }
  } catch {
    return null
  }
}

export function isMatchingSessionToken(
  snapshotToken: string,
  currentToken: string,
  sameTabRenewedToken: string | null = null,
): boolean {
  if (currentToken === snapshotToken || (sameTabRenewedToken !== null && currentToken === sameTabRenewedToken)) {
    return true
  }
  const before = readTokenSessionIdentity(snapshotToken)
  const after = readTokenSessionIdentity(currentToken)
  if (!before || !after) return false
  return before.sub === after.sub && before.sessionId === after.sessionId
}

export function createSessionGuard(readAccessToken: () => string | null) {
  let epoch = 0
  let sameTabToken: string | null = null

  function bumpEpoch() {
    epoch += 1
    sameTabToken = null
  }

  return {
    capture(): SessionSnapshot | null {
      const accessToken = readAccessToken()
      return accessToken ? { epoch, accessToken } : null
    },
    isSame(snapshot: SessionSnapshot | null): boolean {
      if (!snapshot) return false
      const currentToken = readAccessToken()
      if (!currentToken || epoch !== snapshot.epoch) return false
      return isMatchingSessionToken(snapshot.accessToken, currentToken, sameTabToken)
    },
    recordSave(accessToken: string, { isRefresh = false }: { isRefresh?: boolean } = {}) {
      if (!isRefresh) epoch += 1
      sameTabToken = accessToken
    },
    bumpEpoch,
    handleStorageChange(oldToken: string | null, newToken: string | null): boolean {
      if (!newToken) {
        bumpEpoch()
        return false
      }
      if (oldToken && isMatchingSessionToken(oldToken, newToken)) {
        return true
      }
      bumpEpoch()
      return false
    },
  }
}
