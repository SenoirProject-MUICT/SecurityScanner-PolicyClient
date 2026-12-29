import i18n from '@/libs/i18n'
import { signInRateLimitMessage } from '@/libs/auth/rate-limit'

/**
 * The same three rewordings the sign-in page makes. They are repeated here on purpose, so the
 * sign-in page stays exactly as it is.
 */
function friendlyAuthError(message: string) {
  if (message === 'User already registered') return i18n.t('auth.login.errors.alreadyRegistered')
  if (message === 'Invalid login credentials') return i18n.t('auth.login.errors.invalidCredentials')
  if (/password/i.test(message) && /72\s+characters/i.test(message)) return i18n.t('auth.login.errors.passwordBytes')
  return message
}

export function setupAuthError(cause: unknown, fallback: string) {
  return signInRateLimitMessage(cause) ?? (cause instanceof Error && cause.message ? friendlyAuthError(cause.message) : fallback)
}
