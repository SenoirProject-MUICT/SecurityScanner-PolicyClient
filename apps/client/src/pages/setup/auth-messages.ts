import { PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
import { signInRateLimitMessage } from '@/libs/auth/rate-limit'

/**
 * The same three rewordings the sign-in page makes. They are repeated here on purpose, so the
 * sign-in page stays exactly as it is.
 */
function friendlyAuthError(message: string) {
  if (message === 'User already registered') return 'An account with this email already exists. Sign in instead.'
  if (message === 'Invalid login credentials') return "That email and password don't match. Check them and try again."
  if (/password/i.test(message) && /72\s+characters/i.test(message)) return PASSWORD_BYTE_LIMIT_MESSAGE
  return message
}

export function setupAuthError(cause: unknown, fallback: string) {
  return signInRateLimitMessage(cause) ?? (cause instanceof Error && cause.message ? friendlyAuthError(cause.message) : fallback)
}
